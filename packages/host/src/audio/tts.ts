// Text to speech for everything the host says outside a voice-agent call: spoken
// alerts, read-aloud, house speakers, direct-call replies. ONE interface for
// every engine (Kokoro, ElevenLabs, OpenAI, Gemini): stream PCM16 mono at 24 kHz,
// list the voices the engine offers, and refuse in the provider's own words —
// an out-of-credits refusal through the shared mapping (providerLimits.ts) so
// "<Provider> is out of credits" is loud.
//
// NO FALLBACK: an engine that cannot speak throws. The router below never
// reaches for another engine.

import type { TtsBackendId, TtsVoice } from '@patch/wire';

export interface TtsChunk {
  /** PCM16 mono @ 24 kHz. */
  pcm: Int16Array;
  /** First chunk of an utterance — timestamp deltas anchor here. */
  first: boolean;
}

export interface TtsSynthesis {
  iterator: AsyncIterableIterator<TtsChunk>;
  /** Cancel: stops the engine mid-stream. Idempotent. */
  cancel(): Promise<void>;
}

/**
 * What a synthesis is for. `live` is a turn in a conversation, where the first
 * audio matters most; `announce` is something said once to a room or a briefing,
 * where quality matters more. An engine with one model ignores it.
 */
export interface SynthOptions {
  purpose?: 'live' | 'announce';
}

/** What the session speaks through: whichever engine Settings chose. */
export interface TtsSpeaker {
  /** Synthesise `text` in `voice` (an id from the engine's own list). */
  synthesize(text: string, voice?: string, opts?: SynthOptions): Promise<TtsSynthesis>;
  /** True iff the engine can take a request right now. */
  isReady(): boolean;
  close(): Promise<void>;
}

/** One engine. */
export interface TtsBackend extends TtsSpeaker {
  readonly id: TtsBackendId;
  /** The voices the engine offers, read from the provider. Throws with its reason. */
  listVoices(): Promise<TtsVoice[]>;
}

/**
 * The engine Settings chose, read on every utterance so a change applies to the
 * next one. The unchosen engines are never consulted and a failure in the chosen
 * one is not routed to another.
 */
export function createTtsRouter(
  backends: Record<TtsBackendId, TtsBackend>,
  choice: () => TtsBackendId,
): TtsSpeaker {
  const active = (): TtsBackend => backends[choice()];
  return {
    synthesize: (text, voice, opts) => active().synthesize(text, voice, opts),
    isReady: () => active().isReady(),
    close: async () => {
      await Promise.all(Object.values(backends).map((b) => b.close()));
    },
  };
}

/**
 * A synthesis from a stream of raw PCM16 bytes. A network chunk can end
 * mid-sample; the odd byte waits for the next. A stream that ends with no audio
 * is a failure, never a quiet success. `fail` wraps a stream error in the
 * engine's own error type.
 */
export function synthesisFromBytes(
  bytes: AsyncIterable<Uint8Array>,
  abort: AbortController,
  engine: string,
  fail: (message: string) => Error,
): TtsSynthesis {
  let cancelled = false;
  const source = bytes[Symbol.asyncIterator]();
  async function* chunks(): AsyncIterableIterator<TtsChunk> {
    let first = true;
    let carry: number | undefined;
    let sawAudio = false;
    for (;;) {
      let read: IteratorResult<Uint8Array>;
      try {
        read = await source.next();
      } catch (err) {
        if (cancelled) return;
        throw fail(`${engine} stream failed: ${(err as Error).message}`);
      }
      if (read.done) break;
      let part = read.value;
      if (carry !== undefined && part.length > 0) {
        const joined = new Uint8Array(part.length + 1);
        joined[0] = carry;
        joined.set(part, 1);
        part = joined;
        carry = undefined;
      }
      if (part.length % 2 === 1) {
        carry = part[part.length - 1];
        part = part.subarray(0, part.length - 1);
      }
      if (part.length === 0) continue;
      const pcm = new Int16Array(part.length / 2);
      const view = new DataView(part.buffer, part.byteOffset, part.length);
      for (let i = 0; i < pcm.length; i++) pcm[i] = view.getInt16(i * 2, true);
      sawAudio = true;
      yield { pcm, first };
      first = false;
    }
    if (!sawAudio && !cancelled) throw fail(`${engine} returned an empty audio stream`);
  }
  return {
    iterator: chunks(),
    cancel: async () => {
      cancelled = true;
      abort.abort();
      await source.return?.().catch(() => undefined);
    },
  };
}

/** A fetch response body as an async iterable of bytes. */
export async function* bodyBytes(
  body: ReadableStream<Uint8Array>,
): AsyncIterableIterator<Uint8Array> {
  const reader = body.getReader();
  try {
    for (;;) {
      const r = await reader.read();
      if (r.done) return;
      yield r.value;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
