// Answering one `patch.tts.request`: the host's voice engine speaks the text and
// the answer is one WAV clip, or one typed refusal (never an empty clip).

import { describe, it, expect } from 'vitest';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import type { TtsSpeaker } from '../src/audio/tts.js';
import { handleTtsRequest, pcmToWav } from '../src/ttsClip.js';

const silent = pino({ level: 'silent' });

function speaker(chunks: Int16Array[], over: Partial<TtsSpeaker> = {}): TtsSpeaker {
  return {
    isReady: () => true,
    close: async () => {},
    synthesize: async () => ({
      iterator: (async function* () {
        let first = true;
        for (const pcm of chunks) {
          yield { pcm, first };
          first = false;
        }
      })(),
      cancel: async () => {},
    }),
    ...over,
  };
}

async function ask(tts: TtsSpeaker): Promise<Extract<WireEvent, { type: 'patch.tts.response' }>[]> {
  const sent: WireEvent[] = [];
  await handleTtsRequest(
    { type: 'patch.tts.request', requestId: 'r1', hostId: 'd1', text: 'hello' },
    tts,
    (e) => sent.push(e),
    silent,
    'd1',
  );
  return sent.filter((e) => e.type === 'patch.tts.response');
}

describe('handleTtsRequest', () => {
  it('answers once with every chunk joined into one WAV', async () => {
    const out = await ask(speaker([Int16Array.of(1, 2), Int16Array.of(3)]));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ requestId: 'r1', hostId: 'd1', ok: true, mime: 'audio/wav' });
    const wav = Buffer.from(out[0]!.data!, 'base64');
    expect(wav.subarray(0, 4).toString()).toBe('RIFF');
    expect(wav.readUInt32LE(40)).toBe(6);
    expect(wav.readInt16LE(44)).toBe(1);
    expect(wav.readInt16LE(48)).toBe(3);
  });

  it('an engine that is not ready is unavailable, not silence', async () => {
    const out = await ask(speaker([], { isReady: () => false }));
    expect(out[0]!.ok).toBe(false);
    expect(out[0]!.error?.code).toBe('unavailable');
    expect(out[0]!.data).toBeUndefined();
  });

  it('an engine that returns no audio is a failure, not an empty clip', async () => {
    const out = await ask(speaker([]));
    expect(out[0]!.ok).toBe(false);
    expect(out[0]!.error?.code).toBe('internal');
  });

  it('an engine that throws reports its own words', async () => {
    const out = await ask(
      speaker([], {
        synthesize: async () => {
          throw new Error('ElevenLabs is out of credits');
        },
      }),
    );
    expect(out[0]!.error).toEqual({ code: 'internal', message: 'ElevenLabs is out of credits' });
  });

  it('pcmToWav writes a 24 kHz mono 16-bit header', () => {
    const wav = pcmToWav(Int16Array.of(0, 0));
    expect(wav.readUInt32LE(24)).toBe(24000);
    expect(wav.readUInt16LE(22)).toBe(1);
    expect(wav.readUInt16LE(34)).toBe(16);
  });
});
