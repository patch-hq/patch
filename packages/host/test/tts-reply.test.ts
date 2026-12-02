// A reply spoken while it is written, for an engine that answers one request per
// piece of text (tts.ts `sentenceReply`): requests run ahead, audio stays in order.

import { describe, expect, test } from 'vitest';
import {
  SENTENCES_AHEAD,
  sentenceReply,
  type TtsChunk,
  type TtsSynthesis,
} from '../src/audio/tts.js';

/** A scripted engine: each sentence's synthesis waits until the test releases it. */
function engine() {
  const started: string[] = [];
  const cancelled: string[] = [];
  const releases = new Map<string, (fail?: Error) => void>();
  const synthesize = async (sentence: string): Promise<TtsSynthesis> => {
    started.push(sentence);
    let release!: (fail?: Error) => void;
    const gate = new Promise<Error | undefined>((r) => (release = r));
    releases.set(sentence, release);
    async function* iterator(): AsyncIterableIterator<TtsChunk> {
      const fail = await gate;
      if (fail) throw fail;
      // Each sentence's audio is two chunks whose samples say which sentence it was.
      const mark = started.indexOf(sentence) + 1;
      yield { pcm: new Int16Array([mark, mark]), first: true };
      yield { pcm: new Int16Array([mark]), first: false };
    }
    return {
      iterator: iterator(),
      cancel: async () => {
        cancelled.push(sentence);
        release();
      },
    };
  };
  return {
    started,
    cancelled,
    synthesize,
    release: (s: string, fail?: Error) => releases.get(s)!(fail),
  };
}

async function drain(audio: AsyncIterableIterator<TtsChunk>): Promise<TtsChunk[]> {
  const out: TtsChunk[] = [];
  for await (const c of audio) out.push(c);
  return out;
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('sentenceReply', () => {
  test('requests start as sentences arrive, at most two ahead of the one playing, and play in order', async () => {
    const e = engine();
    const reply = sentenceReply(e.synthesize);
    const heard = drain(reply.audio);
    for (const s of ['One.', 'Two.', 'Three.', 'Four.']) reply.say(s);
    reply.end();
    await tick();
    // The first plays, the next two are already being made; the fourth waits its turn.
    expect(SENTENCES_AHEAD).toBe(2);
    expect(e.started).toEqual(['One.', 'Two.', 'Three.']);
    // A later sentence finishing first does not jump the queue.
    e.release('Three.');
    e.release('Two.');
    await tick();
    expect(e.started).toEqual(['One.', 'Two.', 'Three.']);
    e.release('One.');
    await tick();
    expect(e.started).toEqual(['One.', 'Two.', 'Three.', 'Four.']);
    e.release('Four.');
    const chunks = await heard;
    expect(chunks.map((c) => c.pcm[0])).toEqual([1, 1, 2, 2, 3, 3, 4, 4]);
    // Only the reply's very first chunk is its first.
    expect(chunks.map((c) => c.first)).toEqual([
      true,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
  });

  test('the first sentence plays before the rest of the reply is written', async () => {
    const e = engine();
    const reply = sentenceReply(e.synthesize);
    const it = reply.audio;
    reply.say('Hello.');
    e.release('Hello.');
    const first = await it.next();
    expect(first.value?.pcm[0]).toBe(1);
    reply.end();
    expect((await it.next()).value?.pcm[0]).toBe(1);
    expect((await it.next()).done).toBe(true);
  });

  test('a failed sentence fails the reply when its turn comes, after what came before it', async () => {
    const e = engine();
    const reply = sentenceReply(e.synthesize);
    const heard: number[] = [];
    const run = (async () => {
      for await (const c of reply.audio) heard.push(c.pcm[0]!);
    })();
    reply.say('Fine.');
    reply.say('Broken.');
    reply.end();
    await tick();
    e.release('Broken.', new Error('engine refused'));
    e.release('Fine.');
    await expect(run).rejects.toThrow('engine refused');
    expect(heard).toEqual([1, 1]);
  });

  test('a request that cannot start fails the reply', async () => {
    const reply = sentenceReply(async () => {
      throw new Error('no key');
    });
    reply.say('Hi.');
    reply.end();
    await expect(drain(reply.audio)).rejects.toThrow('no key');
  });

  test('cancel stops the audio and every request still running, and drops what is unsaid', async () => {
    const e = engine();
    const reply = sentenceReply(e.synthesize);
    const heard = drain(reply.audio);
    for (const s of ['A.', 'B.', 'C.', 'D.']) reply.say(s);
    await tick();
    await reply.cancel();
    expect(await heard).toEqual([]);
    expect(e.cancelled.sort()).toEqual(['A.', 'B.', 'C.']);
    // Nothing more is asked for after the cancel.
    reply.say('E.');
    await tick();
    expect(e.started).toEqual(['A.', 'B.', 'C.']);
  });

  test('a reply with nothing said ends with no audio', async () => {
    const reply = sentenceReply(engine().synthesize);
    reply.say('   ');
    reply.end();
    expect(await drain(reply.audio)).toEqual([]);
  });
});
