// Read aloud: speak one message's text with the host's own voice engine and
// answer with a WAV clip (`patch.tts.request` -> `patch.tts.response`).
//
// NO FALLBACK: an engine that is not ready, or that fails, is a typed refusal,
// never a silent or empty clip.

import { Buffer } from 'node:buffer';
import type { Logger } from 'pino';
import type { PatchTtsRequestEvent, WireEvent } from '@patch/wire';
import type { TtsSpeaker } from './audio/tts.js';

const SAMPLE_RATE = 24_000;

/** PCM16 mono @ 24 kHz wrapped as a WAV file. */
export function pcmToWav(pcm: Int16Array): Buffer {
  const data = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

/** The whole of `text` in the voice of spoken alerts, as PCM16 mono @ 24 kHz. */
export async function synthesizeWhole(
  tts: Pick<TtsSpeaker, 'synthesize'>,
  text: string,
): Promise<Int16Array> {
  const synth = await tts.synthesize(text, undefined, { purpose: 'announce' });
  const parts: Int16Array[] = [];
  let total = 0;
  for await (const chunk of synth.iterator) {
    parts.push(chunk.pcm);
    total += chunk.pcm.length;
  }
  if (total === 0) throw new Error('the voice engine returned no audio');
  const pcm = new Int16Array(total);
  let at = 0;
  for (const p of parts) {
    pcm.set(p, at);
    at += p.length;
  }
  return pcm;
}

export async function handleTtsRequest(
  event: PatchTtsRequestEvent,
  tts: Pick<TtsSpeaker, 'synthesize' | 'isReady'>,
  sender: (e: WireEvent) => void,
  logger: Logger,
  hostId: string,
): Promise<void> {
  const base = { type: 'patch.tts.response' as const, requestId: event.requestId, hostId };
  if (!tts.isReady()) {
    sender({
      ...base,
      ok: false,
      error: { code: 'unavailable', message: 'voice engine is not ready on this host' },
    });
    return;
  }
  try {
    const pcm = await synthesizeWhole(tts, event.text);
    sender({ ...base, ok: true, mime: 'audio/wav', data: pcmToWav(pcm).toString('base64') });
  } catch (err) {
    logger.error({ err, requestId: event.requestId }, 'tts clip failed');
    sender({ ...base, ok: false, error: { code: 'internal', message: (err as Error).message } });
  }
}
