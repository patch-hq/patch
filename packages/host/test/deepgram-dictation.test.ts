// Dictation on the `deepgram` engine (spec/07 § Dictation engines): the live
// words stream back as they are spoken and ARE the transcript, and with tidy-up
// on each finished phrase is read once by Whisper and swapped in place.
// Driven against a local stand-in for Deepgram's streaming endpoint.

import { afterEach, describe, expect, test } from 'vitest';
import pino from 'pino';
import { WebSocketServer, type WebSocket as WsSocket } from 'ws';
import type { AudioEvent } from '@patch/wire/audio';
import {
  DeepgramDictationSession,
  type DeepgramDictationDeps,
} from '../src/audio/deepgram-dictation.js';
import type { WhisperBackend } from '../src/audio/whisper.js';

const logger = pino({ level: 'silent' });

interface FakeDeepgram {
  url: string;
  socket: () => Promise<WsSocket>;
  received: { binary: number; control: string[]; headers: Record<string, string | undefined> };
  close: () => Promise<void>;
}

async function fakeDeepgram(
  onControl?: (sock: WsSocket, msg: { type: string }) => void,
  onAudio?: (sock: WsSocket, pcm: Int16Array) => void,
): Promise<FakeDeepgram> {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>((r) => wss.on('listening', () => r()));
  const received: FakeDeepgram['received'] = { binary: 0, control: [], headers: {} };
  let resolveSock!: (s: WsSocket) => void;
  const sockP = new Promise<WsSocket>((r) => (resolveSock = r));
  wss.on('connection', (sock, req) => {
    received.headers.authorization = req.headers.authorization;
    received.headers.url = req.url;
    sock.on('message', (data, isBinary) => {
      if (isBinary) {
        received.binary += 1;
        const b = data as Buffer;
        onAudio?.(sock, new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)));
        return;
      }
      const msg = JSON.parse(String(data)) as { type: string };
      received.control.push(msg.type);
      onControl?.(sock, msg);
    });
    resolveSock(sock);
  });
  const port = (wss.address() as { port: number }).port;
  return {
    url: `ws://127.0.0.1:${port}/v1/listen`,
    socket: () => sockP,
    received,
    close: () => new Promise((r) => wss.close(() => r())),
  };
}

function result(
  transcript: string,
  o: {
    start: number;
    duration: number;
    isFinal?: boolean;
    speechFinal?: boolean;
  },
): string {
  return JSON.stringify({
    type: 'Results',
    start: o.start,
    duration: o.duration,
    is_final: o.isFinal ?? false,
    speech_final: o.speechFinal ?? false,
    channel: { alternatives: [{ transcript }] },
  });
}

/** What Deepgram does for CloseStream: the last results it holds, then its Metadata, then a normal close. */
function endStream(sock: WsSocket, tail: string[] = []): void {
  for (const t of tail) sock.send(t);
  sock.send(JSON.stringify({ type: 'Metadata', duration: 0 }));
  sock.close(1000);
}
const onCloseStream =
  (tail: string[] = []) =>
  (sock: WsSocket, msg: { type: string }): void => {
    if (msg.type === 'CloseStream') endStream(sock, tail);
  };

const tick = (ms = 30): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (cond()) return;
    await tick(20);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const partials = (audio: AudioEvent[]): string[] =>
  audio.flatMap((e) => (e.type === 'audio.transcript_partial' ? [e.text] : []));
const finals = (audio: AudioEvent[]): string[] =>
  audio.flatMap((e) => (e.type === 'audio.transcript_final' ? [e.text] : []));

function whisper(
  answer: (pcm: Int16Array) => Promise<string>,
): WhisperBackend & { calls: Int16Array[] } {
  const calls: Int16Array[] = [];
  return {
    calls,
    supportsLivePartials: false,
    async transcribe(pcm) {
      calls.push(pcm);
      return answer(pcm);
    },
    async transcribeClip() {
      return '';
    },
    async close() {},
  };
}

const ONE_SECOND = 16000;
let cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const c of cleanup) await c();
  cleanup = [];
});

async function open(opts: {
  tidyWith?: WhisperBackend;
  onControl?: Parameters<typeof fakeDeepgram>[0];
  onAudio?: Parameters<typeof fakeDeepgram>[1];
  deps?: Partial<DeepgramDictationDeps>;
}) {
  const dg = await fakeDeepgram(opts.onControl, opts.onAudio);
  const audio: AudioEvent[] = [];
  const session = new DeepgramDictationSession('s1', {
    logger,
    apiKey: 'dg-test-key-0000000000',
    sendAudio: (e) => audio.push(e),
    wsUrl: dg.url,
    ...(opts.tidyWith ? { tidyWith: opts.tidyWith } : {}),
    ...opts.deps,
  });
  cleanup.push(async () => {
    await session.close();
    await dg.close();
  });
  session.start();
  return { dg, audio, session };
}

describe('Deepgram dictation — the live words are the transcript', () => {
  test('streams the mic and shows every word as it arrives, interim then final', async () => {
    const { dg, audio, session } = await open({});
    // Audio sent before the socket opened is held and flushed, not lost.
    session.onMicFrame(new Int16Array(640));
    const sock = await dg.socket();
    session.onMicFrame(new Int16Array(640));
    await until(() => dg.received.binary === 2, 'both frames at Deepgram');
    expect(dg.received.headers.authorization).toBe('Token dg-test-key-0000000000');
    expect(dg.received.headers.url).toContain('interim_results=true');
    expect(dg.received.headers.url).toContain('encoding=linear16');

    sock.send(result('buy oat', { start: 0, duration: 0.8 }));
    sock.send(result('buy oat milk', { start: 0, duration: 1.2, isFinal: true }));
    sock.send(result('and', { start: 1.2, duration: 0.3 }));
    await until(() => partials(audio).length === 3, 'three partials');
    expect(partials(audio)).toEqual(['buy oat', 'buy oat milk', 'buy oat milk and']);
  });

  test('finishing flushes Deepgram and answers with the whole dictation, nothing re-transcribed', async () => {
    const { dg, audio, session } = await open({
      onControl: onCloseStream([
        result('and some bread', { start: 1.2, duration: 1, isFinal: true }),
      ]),
    });
    const sock = await dg.socket();
    session.onMicFrame(new Int16Array(640));
    sock.send(result('buy oat milk', { start: 0, duration: 1.2, isFinal: true }));
    sock.send(result('and some', { start: 1.2, duration: 0.5 }));
    await until(() => partials(audio).length === 2, 'partials');
    await session.finish();
    expect(dg.received.control).toContain('CloseStream');
    expect(finals(audio)).toEqual(['buy oat milk and some bread']);
  });

  test('a stream Deepgram never ends fails the dictation; it is never answered as a complete final', async () => {
    const { dg, audio, session } = await open({
      deps: { finalizeQuietMs: 150 },
    });
    const sock = await dg.socket();
    session.onMicFrame(new Int16Array(640));
    sock.send(result('hello there', { start: 0, duration: 1 }));
    await until(() => partials(audio).length === 1, 'partial');
    await session.finish();
    expect(finals(audio)).toEqual([]);
    expect(audio.find((e) => e.type === 'audio.error')).toMatchObject({
      code: 'deepgram_unavailable',
    });
  });

  test('a connection Deepgram refuses fails the dictation loudly', async () => {
    const audio: AudioEvent[] = [];
    const session = new DeepgramDictationSession('s1', {
      logger,
      apiKey: 'dg-test-key-0000000000',
      sendAudio: (e) => audio.push(e),
      wsUrl: 'ws://127.0.0.1:1/v1/listen',
    });
    cleanup.push(async () => session.close());
    session.start();
    await until(() => audio.some((e) => e.type === 'audio.error'), 'an error');
    const err = audio.find((e) => e.type === 'audio.error');
    expect(err).toMatchObject({ code: 'deepgram_unavailable' });
    // Nothing more is said for a failed session — no final that looks like success.
    await session.finish();
    expect(finals(audio)).toEqual([]);
  });

  test('a missing key is told apart from Deepgram being down: voice_key_missing, not deepgram_unavailable', async () => {
    const audio: AudioEvent[] = [];
    const session = new DeepgramDictationSession('s1', {
      logger,
      apiKey: () => undefined,
      sendAudio: (e) => audio.push(e),
    });
    cleanup.push(async () => session.close());
    session.start();
    await until(() => audio.some((e) => e.type === 'audio.error'), 'an error');
    expect(audio.find((e) => e.type === 'audio.error')).toMatchObject({
      code: 'voice_key_missing',
    });
  });

  test('Deepgram closing mid-dictation is a failure, not a quiet end', async () => {
    const { dg, audio, session } = await open({});
    const sock = await dg.socket();
    session.onMicFrame(new Int16Array(640));
    sock.close(1011, 'internal');
    await until(() => audio.some((e) => e.type === 'audio.error'), 'an error');
    expect(audio.find((e) => e.type === 'audio.error')).toMatchObject({
      code: 'deepgram_unavailable',
    });
  });
});

describe('Deepgram dictation — tidy-up with Whisper as it goes', () => {
  test('each finished phrase is read by Whisper and swapped in place while the next goes on', async () => {
    const w = whisper(async () => 'Buy oat milk.');
    const { dg, audio, session } = await open({ tidyWith: w });
    const sock = await dg.socket();
    // Two seconds of audio, so the phrase's own stretch can be cut out of it.
    session.onMicFrame(new Int16Array(2 * ONE_SECOND));
    await until(() => dg.received.binary === 1, 'audio at Deepgram');
    sock.send(result('by oat milk', { start: 0.5, duration: 1, isFinal: true, speechFinal: true }));
    sock.send(result('and', { start: 1.8, duration: 0.2 }));
    await until(() => partials(audio).includes('Buy oat milk. and'), 'the tidied phrase');
    // Whisper heard the phrase's own audio, padded at both edges — not the whole stream.
    expect(w.calls).toHaveLength(1);
    expect(w.calls[0]!.length).toBe(Math.round((1 + 2 * 0.25) * ONE_SECOND));
  });

  test('a finish waits for the last phrase to be tidied', async () => {
    const w = whisper(async () => {
      await tick(100);
      return 'And some bread.';
    });
    const { dg, audio, session } = await open({
      tidyWith: w,
      onControl: onCloseStream([result('and sum bread', { start: 0, duration: 1, isFinal: true })]),
    });
    await dg.socket();
    session.onMicFrame(new Int16Array(ONE_SECOND));
    await session.finish();
    expect(finals(audio)).toEqual(['And some bread.']);
  });

  test('words Deepgram never finalised are inside the audio Whisper hears at the finish', async () => {
    const w = whisper(async () => 'Buy oat milk and bread.');
    // The stream ends with nothing more: the tail is only ever an interim.
    const { dg, session } = await open({ tidyWith: w, onControl: onCloseStream() });
    const sock = await dg.socket();
    session.onMicFrame(new Int16Array(4 * ONE_SECOND));
    await until(() => dg.received.binary === 1, 'audio at Deepgram');
    sock.send(result('buy oat milk', { start: 0.5, duration: 1, isFinal: true }));
    sock.send(result('and bread', { start: 1.6, duration: 1.4 }));
    await tick();
    await session.finish();
    // The phrase runs to the end of the audio, so the tail words are in what Whisper reads.
    expect(w.calls).toHaveLength(1);
    expect(w.calls[0]!.length).toBe(Math.round((3.5 + 0.25) * ONE_SECOND));
  });

  test('a finish waits as long as the last tidy-up takes, never falling back to raw words', async () => {
    const w = whisper(async () => {
      await tick(6500);
      return 'And some bread.';
    });
    const { dg, audio, session } = await open({
      tidyWith: w,
      onControl: onCloseStream([result('and sum bread', { start: 0, duration: 1, isFinal: true })]),
    });
    await dg.socket();
    session.onMicFrame(new Int16Array(ONE_SECOND));
    await session.finish();
    expect(finals(audio)).toEqual(['And some bread.']);
  }, 20000);

  test('a failed tidy-up is reported once and the live words stand', async () => {
    const w = whisper(async () => {
      throw new Error('groq whisper 500');
    });
    const { dg, audio, session } = await open({ tidyWith: w });
    const sock = await dg.socket();
    session.onMicFrame(new Int16Array(ONE_SECOND));
    sock.send(result('first bit', { start: 0, duration: 0.4, isFinal: true, speechFinal: true }));
    sock.send(
      result('second bit', { start: 0.5, duration: 0.4, isFinal: true, speechFinal: true }),
    );
    await until(() => w.calls.length === 2, 'two tidy-ups');
    await tick();
    const errors = audio.filter((e) => e.type === 'audio.error');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ code: 'whisper_unavailable' });
    expect(partials(audio).at(-1)).toBe('first bit second bit');
  });

  test('tidy-up off: Whisper is never asked', async () => {
    const { dg, audio, session } = await open({});
    const sock = await dg.socket();
    session.onMicFrame(new Int16Array(ONE_SECOND));
    sock.send(result('as said', { start: 0, duration: 0.5, isFinal: true, speechFinal: true }));
    await until(() => partials(audio).length === 1, 'partial');
    expect(partials(audio)).toEqual(['as said']);
  });
});

// A word every 0.4 s, each window of the audio holding its own number as the sample value, so what
// the fake provider "hears" is read from the samples it was actually given.
const WORD_SAMPLES = 6400;
const wordsAudio = (n: number): Int16Array => {
  const pcm = new Int16Array(n * WORD_SAMPLES);
  for (let i = 0; i < n; i++) pcm.fill(i + 1, i * WORD_SAMPLES, (i + 1) * WORD_SAMPLES);
  return pcm;
};
const wordOf = (n: number): string => `w${n}`;

/**
 * Deepgram working through what it was sent at `paceMs` a word: each finished 0.4 s window is a
 * final result carrying the word its samples encode, and the end of the stream is answered after the backlog.
 */
function slowDeepgram(paceMs: number) {
  const received: number[] = [];
  let done = 0;
  let flushing = false;
  let working = false;
  let sock: WsSocket | null = null;
  const work = (): void => {
    if (working || !sock) return;
    working = true;
    const next = (): void => {
      if (done < Math.floor(received.length / WORD_SAMPLES)) {
        const word = received[done * WORD_SAMPLES]!;
        sock!.send(
          result(wordOf(word), {
            start: done * 0.4,
            duration: 0.4,
            isFinal: true,
            speechFinal: true,
          }),
        );
        done += 1;
        setTimeout(next, paceMs);
        return;
      }
      working = false;
      if (flushing) endStream(sock!);
    };
    next();
  };
  return {
    onAudio: (s: WsSocket, pcm: Int16Array) => {
      sock = s;
      for (const v of pcm) received.push(v);
      work();
    },
    onControl: (s: WsSocket, msg: { type: string }) => {
      sock = s;
      if (msg.type === 'CloseStream') {
        flushing = true;
        work();
      }
    },
  };
}

describe('Deepgram dictation — a finish covers all the audio or fails', () => {
  test('a long burst worked through slowly is answered whole, with every word once and in order', async () => {
    const pace = 25;
    const provider = slowDeepgram(pace);
    const { audio, session } = await open({
      ...provider,
      deps: { finalizeQuietMs: 500 },
    });
    const words = 215;
    const pcm = wordsAudio(words);
    // 86 s of audio arrives in one burst, as after a redial that replays everything.
    for (let at = 0; at < pcm.length; at += 640) {
      session.onMicFrame(pcm.subarray(at, at + 640));
    }
    await session.finish();
    expect(audio.filter((e) => e.type === 'audio.error')).toEqual([]);
    expect(finals(audio)).toEqual([
      Array.from({ length: words }, (_, i) => wordOf(i + 1)).join(' '),
    ]);
  }, 20000);

  test('one line says what was recorded, what was covered, the engine and the outcome, and nothing that was said', async () => {
    const lines: Array<Record<string, unknown>> = [];
    const stream = { write: (l: string) => lines.push(JSON.parse(l)) };
    const { dg, audio, session } = await open({
      deps: { logger: pino({ level: 'info' }, stream), finalizeQuietMs: 100 },
    });
    const sock = await dg.socket();
    session.onMicFrame(new Int16Array(5 * ONE_SECOND));
    sock.send(result('private words', { start: 0, duration: 2, isFinal: true, speechFinal: true }));
    await until(() => partials(audio).length === 1, 'partial');
    await session.finish();
    const line = lines.find((l) => l.outcome !== undefined)!;
    expect(line).toMatchObject({
      engine: 'deepgram',
      recordedSeconds: 5,
      coveredSeconds: 2,
      outcome: 'failed',
    });
    expect(JSON.stringify(lines)).not.toContain('private words');
  });
});

describe('Deepgram dictation — an ordinary dictation is never mistaken for a short one', () => {
  const noError = (audio: AudioEvent[]): void =>
    expect(audio.filter((e) => e.type === 'audio.error')).toEqual([]);

  test('results that stop 0.5 s before the end, in silence, and no from_finalize at all', async () => {
    const { dg, audio, session } = await open({
      onControl: onCloseStream(),
      deps: { finalizeQuietMs: 200 },
    });
    const sock = await dg.socket();
    session.onMicFrame(new Int16Array(4 * ONE_SECOND));
    sock.send(result('all of it', { start: 0, duration: 3.5, isFinal: true, speechFinal: true }));
    await until(() => partials(audio).length === 1, 'partial');
    await session.finish();
    noError(audio);
    expect(finals(audio)).toEqual(['all of it']);
  });

  test('a recording of only silence is answered empty, not as a shortfall', async () => {
    const { dg, audio, session } = await open({
      onControl: onCloseStream(),
      deps: { finalizeQuietMs: 200 },
    });
    await dg.socket();
    session.onMicFrame(new Int16Array(3 * ONE_SECOND));
    await session.finish();
    noError(audio);
    expect(finals(audio)).toEqual(['']);
  });

  test('a very short recording is answered whole', async () => {
    const { dg, audio, session } = await open({
      onControl: onCloseStream(),
      deps: { finalizeQuietMs: 200 },
    });
    await dg.socket();
    session.onMicFrame(new Int16Array(640));
    await session.finish();
    noError(audio);
    expect(finals(audio)).toEqual(['']);
  });

  test('a stream that closes badly before saying it finished is a shortfall', async () => {
    const { dg, audio, session } = await open({
      onControl: (sock, msg) => {
        if (msg.type === 'CloseStream') sock.close(1011, 'internal');
      },
    });
    const sock = await dg.socket();
    session.onMicFrame(new Int16Array(4 * ONE_SECOND));
    sock.send(result('half', { start: 0, duration: 2, isFinal: true, speechFinal: true }));
    await until(() => partials(audio).length === 1, 'partial');
    await session.finish();
    expect(finals(audio)).toEqual([]);
    expect(audio.find((e) => e.type === 'audio.error')).toMatchObject({
      code: 'deepgram_unavailable',
    });
  });
});
