// Shared by the speech engines that answer one HTTP request per sentence with
// the audio in the response (DeepInfra, Cartesia, Google Cloud): reading the
// provider's own words out of a refusal, and refusing audio that is not the raw
// PCM16 mono 24 kHz every engine must hand on.
//
// NO FALLBACK: a container header where raw samples were asked for is an error
// in the engine's words, never audio played as noise.

import type { TtsVoice } from '@patch/wire';

/** PCM16 mono at 24 kHz: bytes per second of audio. */
export const BYTES_PER_SECOND = 48_000;

/** A refusal in the provider's own words: `HTTP 401: <message>`, or the bare status. */
export function refusalText(status: number, body: string): string {
  let detail = body.slice(0, 300);
  try {
    const j = JSON.parse(body) as unknown;
    const found = messageOf(j);
    if (found !== undefined) detail = found;
  } catch {
    // Not JSON: the raw text above stands.
  }
  return `HTTP ${status}${detail ? `: ${detail}` : ''}`;
}

function messageOf(j: unknown): string | undefined {
  if (j === null || typeof j !== 'object') return undefined;
  const o = j as Record<string, unknown>;
  const err = o['error'];
  if (typeof err === 'string') return err;
  if (err !== null && typeof err === 'object') {
    const e = err as Record<string, unknown>;
    const status = typeof e['status'] === 'string' ? `${e['status']} ` : '';
    if (typeof e['message'] === 'string') return `${status}${e['message']}`.trim();
  }
  const detail = o['detail'];
  if (typeof detail === 'string') return detail;
  if (Array.isArray(detail)) {
    const msgs = detail
      .map((d) => (d !== null && typeof d === 'object' ? (d as { msg?: unknown }).msg : undefined))
      .filter((m): m is string => typeof m === 'string');
    if (msgs.length > 0) return msgs.join('; ');
  }
  if (typeof o['message'] === 'string') return o['message'];
  return undefined;
}

/** True when `bytes` begins a RIFF/WAVE container rather than raw samples. */
export function startsWithWavHeader(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46
  );
}

/**
 * The bytes of a response that must be raw PCM16, passed on unchanged; a stream
 * that opens with a WAV header fails with `fail`'s error.
 */
export async function* rawPcmOnly(
  source: AsyncIterable<Uint8Array>,
  engine: string,
  fail: (message: string) => Error,
): AsyncIterableIterator<Uint8Array> {
  let checked = false;
  for await (const part of source) {
    if (!checked && part.length >= 4) {
      checked = true;
      if (startsWithWavHeader(part)) {
        throw fail(`${engine} returned a WAV container where raw PCM16 was asked for`);
      }
    }
    yield part;
  }
}

/** The canonical RIFF/WAVE header: `RIFF`, size, `WAVE`, a 16-byte `fmt ` chunk, then `data` and its size. */
const WAV_HEADER_BYTES = 44;

/**
 * A stream that is a run of small WAV files back to back (DeepInfra's Inworld
 * answers `response_format: "pcm"` this way, one header per chunk), as the raw
 * PCM16 samples of all of them, handed on as each arrives. Every header must be
 * 16-bit mono PCM at `sampleRate`; anything else is an error, never resampled
 * or played as noise.
 */
export async function* wavFramesToPcm(
  source: AsyncIterable<Uint8Array>,
  sampleRate: number,
  engine: string,
  fail: (message: string) => Error,
): AsyncIterableIterator<Uint8Array> {
  let pending = new Uint8Array(0);
  let dataLeft = 0;
  const tag = (b: Uint8Array, at: number): string => String.fromCharCode(...b.subarray(at, at + 4));
  for await (const part of source) {
    const joined = new Uint8Array(pending.length + part.length);
    joined.set(pending, 0);
    joined.set(part, pending.length);
    pending = joined;
    for (;;) {
      if (dataLeft > 0) {
        if (pending.length === 0) break;
        const take = Math.min(dataLeft, pending.length);
        yield pending.slice(0, take);
        pending = pending.subarray(take);
        dataLeft -= take;
        continue;
      }
      if (pending.length < WAV_HEADER_BYTES) break;
      const view = new DataView(pending.buffer, pending.byteOffset, WAV_HEADER_BYTES);
      if (
        tag(pending, 0) !== 'RIFF' ||
        tag(pending, 8) !== 'WAVE' ||
        tag(pending, 12) !== 'fmt ' ||
        view.getUint32(16, true) !== 16 ||
        tag(pending, 36) !== 'data'
      ) {
        throw fail(`${engine} returned audio that is not a run of WAV files`);
      }
      const format = view.getUint16(20, true);
      const channels = view.getUint16(22, true);
      const rate = view.getUint32(24, true);
      const bits = view.getUint16(34, true);
      if (format !== 1 || channels !== 1 || bits !== 16 || rate !== sampleRate) {
        throw fail(
          `${engine} returned audio that is not PCM16 mono at ${sampleRate} Hz ` +
            `(format ${format}, ${channels} channel(s), ${bits}-bit, ${rate} Hz)`,
        );
      }
      dataLeft = view.getUint32(40, true);
      pending = pending.subarray(WAV_HEADER_BYTES);
    }
  }
  if (dataLeft > 0 || pending.length > 0) {
    throw fail(`${engine} ended its audio part-way through a WAV file`);
  }
}

/**
 * The PCM16 samples of a 16-bit mono WAV file, with its header taken off. A
 * file that is not 16-bit mono PCM at `sampleRate` is an error, never resampled
 * on a guess.
 */
export function wavToPcm16(
  wav: Uint8Array,
  sampleRate: number,
  engine: string,
  fail: (message: string) => Error,
): Uint8Array {
  const view = new DataView(wav.buffer, wav.byteOffset, wav.length);
  const tag = (at: number): string => String.fromCharCode(...wav.subarray(at, at + 4));
  if (wav.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') {
    throw fail(`${engine} did not return a WAV file`);
  }
  let at = 12;
  let fmtChecked = false;
  while (at + 8 <= wav.length) {
    const id = tag(at);
    const size = view.getUint32(at + 4, true);
    const body = at + 8;
    if (id === 'fmt ') {
      const format = view.getUint16(body, true);
      const channels = view.getUint16(body + 2, true);
      const rate = view.getUint32(body + 4, true);
      const bits = view.getUint16(body + 14, true);
      if (format !== 1 || channels !== 1 || bits !== 16 || rate !== sampleRate) {
        throw fail(
          `${engine} returned audio that is not PCM16 mono at ${sampleRate} Hz ` +
            `(format ${format}, ${channels} channel(s), ${bits}-bit, ${rate} Hz)`,
        );
      }
      fmtChecked = true;
    } else if (id === 'data') {
      if (!fmtChecked) throw fail(`${engine} returned a WAV file with no format chunk`);
      // A streamed WAV may leave the size unset (0 or 0xFFFFFFFF): the data runs to the end.
      const end =
        size === 0 || size === 0xffffffff ? wav.length : Math.min(wav.length, body + size);
      return wav.subarray(body, end);
    }
    at = body + size + (size % 2);
  }
  throw fail(`${engine} returned a WAV file with no audio`);
}

/** Voices in the order the provider's default comes first, the rest by name. */
export function defaultFirst(voices: TtsVoice[], defaultId: string): TtsVoice[] {
  return [...voices].sort(
    (a, b) =>
      Number(b.id === defaultId) - Number(a.id === defaultId) || a.name.localeCompare(b.name),
  );
}
