// Text to speech for everything the host says: spoken alerts, read-aloud, house
// speakers, direct-call replies and the Local voice agent's replies. ONE
// interface for every engine (Kokoro, ElevenLabs, OpenAI, Gemini, Deepgram):
// stream PCM16 mono at 24 kHz, list the voices the engine
// offers, and refuse in the provider's own words — an out-of-credits refusal
// through the shared mapping (providerLimits.ts) so "<Provider> is out of
// credits" is loud.
//
// Two ways to speak: `synthesize` says one piece of text, and `openReply` speaks
// a reply whose sentences arrive while it is being written. An engine with a
// streaming input (Deepgram) holds one connection for the reply; an engine that
// only answers one request at a time speaks it through `sentenceReply`, which
// keeps the next sentences' requests running while the current one plays.
//
// NO FALLBACK: an engine that cannot speak throws. The router below never
// reaches for another engine.

import type { TtsBackendId, TtsVoice } from '@patch/wire';
import { withoutSymbols } from './speechText.js';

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
 * One reply spoken while it is written. Sentences go in as they complete, audio
 * comes out in order, and `audio` ends once `end()` was called and the last
 * sentence is spoken. A failure is thrown from `audio` in the engine's words.
 */
export interface TtsReply {
  /** One more sentence of the reply, as it is to be spoken. */
  say(sentence: string): void;
  /** No more text is coming. */
  end(): void;
  /** Stop at once and drop everything unspoken (the user spoke over it). Idempotent. */
  cancel(): Promise<void>;
  audio: AsyncIterableIterator<TtsChunk>;
  /** The model speaking the reply, where the engine's price depends on it (ElevenLabs, DeepInfra). */
  model?: string;
  /** DeepInfra only: what a character costs on `model`; `null` when DeepInfra lists no such price. */
  usdPerCharacter?: number | null;
}

/**
 * What a synthesis is for. `live` is a turn in a conversation, where the first
 * audio matters most; `announce` is something said once to a room or a briefing,
 * where quality matters more. An engine with one model ignores it.
 */
export interface SynthOptions {
  purpose?: 'live' | 'announce';
  /** The model to speak with, for an engine whose model is the caller's to name (DeepInfra); absent: the one chosen in Settings. */
  model?: string;
}

/** What the session speaks through: whichever engine Settings chose. */
export interface TtsSpeaker {
  /** Synthesise `text` in `voice` (an id from the engine's own list). */
  synthesize(text: string, voice?: string, opts?: SynthOptions): Promise<TtsSynthesis>;
  /** Speak a reply whose sentences arrive while it is written. */
  openReply(voice?: string, opts?: SynthOptions): TtsReply;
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
 * one is not routed to another. A caller that names no voice gets the account's
 * voice for the engine (`voiceFor`: the one chosen, else the engine's default).
 */
export function createTtsRouter(
  backends: Record<TtsBackendId, TtsBackend>,
  choice: () => TtsBackendId,
  voiceFor: (engine: TtsBackendId) => string | undefined = () => undefined,
): TtsSpeaker {
  const active = (): TtsBackend => backends[choice()];
  return {
    synthesize: (text, voice, opts) =>
      active().synthesize(withoutSymbols(text), voice ?? voiceFor(choice()), opts),
    openReply: (voice, opts) => {
      const reply = active().openReply(voice ?? voiceFor(choice()), opts);
      // Every engine is spoken through here: no emoji or symbol reaches any of them.
      return Object.assign(Object.create(reply) as TtsReply, {
        say: (sentence: string) => reply.say(withoutSymbols(sentence)),
        end: () => reply.end(),
        cancel: () => reply.cancel(),
        audio: reply.audio,
      });
    },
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

/** How many sentences' requests run ahead of the one being played. */
export const SENTENCES_AHEAD = 2;

interface Clip {
  synthesis?: TtsSynthesis;
  chunks: TtsChunk[];
  done: boolean;
  failed: boolean;
  error?: unknown;
}

/**
 * A reply for an engine that answers one request per piece of text: each
 * sentence is its own request, started as soon as it arrives while at most
 * `ahead` sentences wait behind the one playing, and their audio is handed on
 * strictly in order. The first sentence plays as soon as its audio starts; a
 * failed sentence fails the reply when its turn comes, after what came before it.
 */
export function sentenceReply(
  synthesize: (sentence: string) => Promise<TtsSynthesis>,
  ahead: number = SENTENCES_AHEAD,
): TtsReply {
  const waiting: string[] = [];
  const clips: Clip[] = [];
  let ended = false;
  let cancelled = false;
  let wake: (() => void) | null = null;
  const poke = (): void => {
    const w = wake;
    wake = null;
    w?.();
  };
  const sleep = (): Promise<void> => new Promise<void>((r) => (wake = r));

  const start = (): void => {
    while (!cancelled && waiting.length > 0 && clips.length <= ahead) {
      const text = waiting.shift()!;
      const clip: Clip = { chunks: [], done: false, failed: false };
      clips.push(clip);
      void (async () => {
        try {
          const synthesis = await synthesize(text);
          clip.synthesis = synthesis;
          if (cancelled) {
            await synthesis.cancel();
            return;
          }
          for await (const chunk of synthesis.iterator) {
            clip.chunks.push(chunk);
            poke();
          }
        } catch (err) {
          clip.failed = true;
          clip.error = err;
        } finally {
          clip.done = true;
          poke();
        }
      })();
    }
  };

  async function* audio(): AsyncIterableIterator<TtsChunk> {
    let first = true;
    for (;;) {
      if (cancelled) return;
      const head = clips[0];
      if (head === undefined) {
        if (ended && waiting.length === 0) return;
        await sleep();
        continue;
      }
      const chunk = head.chunks.shift();
      if (chunk !== undefined) {
        yield { pcm: chunk.pcm, first };
        first = false;
        continue;
      }
      if (head.failed) throw head.error;
      if (head.done) {
        clips.shift();
        start();
        continue;
      }
      await sleep();
    }
  }

  return {
    say(sentence) {
      if (cancelled || ended || sentence.trim() === '') return;
      waiting.push(sentence);
      start();
      poke();
    },
    end() {
      ended = true;
      poke();
    },
    async cancel() {
      if (cancelled) return;
      cancelled = true;
      waiting.length = 0;
      poke();
      await Promise.all(clips.map((c) => c.synthesis?.cancel().catch(() => undefined)));
    },
    audio: audio(),
  };
}
