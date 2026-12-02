// Gemini text to speech, a speech-out engine behind the shared TtsBackend
// interface (tts.ts). It uses the Interactions API with `stream: true`, which
// answers with server-sent events whose audio deltas are headerless PCM16 mono
// at 24 kHz. Uses the host's Gemini key — the one voice calls already use.
//
// NO FALLBACK: no key, no voice, a refusal (bad key, quota spent) or a stream
// that dies part-way all throw with the provider's own words.

import type { Logger } from 'pino';
import { GEMINI_VOICES } from '@patch/wire/audio';
import type { TtsVoice } from '@patch/wire';
import { readKey, type KeySource } from './keySource.js';
import { throwIfProviderLimit } from './providerLimits.js';
import {
  bodyBytes,
  synthesisFromBytes,
  type SynthOptions,
  type TtsBackend,
  type TtsChunk,
  type TtsReply,
  type TtsSynthesis,
  sentenceReply,
} from './tts.js';
import { ttsAudioUsd, type SpeechUsage } from './voiceCost.js';

export const GEMINI_INTERACTIONS_URL =
  'https://generativelanguage.googleapis.com/v1beta/interactions';
export const GEMINI_TTS_MODEL = 'gemini-3.8-flash-tts';
const BYTES_PER_SECOND = 48_000;

export class GeminiTtsError extends Error {
  override readonly name = 'GeminiTtsError';
}

export interface CreateGeminiTtsOptions {
  apiKey: KeySource;
  logger: Logger;
  onUsage?: (usage: SpeechUsage) => void;
  fetchImpl?: typeof fetch;
  url?: string;
  now?: () => number;
}

/** Gemini's own explanation of a refusal: its status and message, or the bare HTTP status. */
async function refusal(res: Response): Promise<string> {
  const body = await res.text().catch(() => '');
  let detail = body.slice(0, 300);
  try {
    const j = JSON.parse(body) as { error?: { message?: string; status?: string } };
    if (j.error?.message) detail = `${j.error.status ?? ''} ${j.error.message}`.trim();
  } catch {
    // Not JSON: the raw text above stands.
  }
  return `HTTP ${res.status}${detail ? `: ${detail}` : ''}`;
}

/** The audio of each `step.delta` event in an SSE body, as bytes. */
async function* audioDeltas(body: ReadableStream<Uint8Array>): AsyncIterableIterator<Uint8Array> {
  const decoder = new TextDecoder();
  let buffer = '';
  const handle = function* (line: string): Generator<Uint8Array> {
    if (!line.startsWith('data:')) return;
    const payload = line.slice(5).trim();
    if (payload === '' || payload === '[DONE]') return;
    const event = JSON.parse(payload) as {
      event_type?: string;
      delta?: { type?: string; data?: string };
      error?: { message?: string; status?: string };
    };
    if (event.error) {
      throw new GeminiTtsError(`${event.error.status ?? ''} ${event.error.message ?? ''}`.trim());
    }
    if (event.event_type === 'step.delta' && event.delta?.type === 'audio' && event.delta.data) {
      yield Buffer.from(event.delta.data, 'base64');
    }
  };
  for await (const part of bodyBytes(body)) {
    buffer += decoder.decode(part, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).replace(/\r$/, '');
      buffer = buffer.slice(nl + 1);
      yield* handle(line);
    }
  }
  yield* handle(buffer.trim());
}

export class GeminiTtsBackend implements TtsBackend {
  readonly id = 'gemini' as const;
  private readonly fetchImpl: typeof fetch;
  private readonly url: string;
  private readonly now: () => number;

  constructor(private readonly opts: CreateGeminiTtsOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.url = opts.url ?? GEMINI_INTERACTIONS_URL;
    this.now = opts.now ?? Date.now;
  }

  /** One request per sentence, the next ones running while the current one plays. */
  openReply(voice?: string, opts?: SynthOptions): TtsReply {
    return sentenceReply((sentence) => this.synthesize(sentence, voice, opts));
  }

  isReady(): boolean {
    return readKey(this.opts.apiKey) !== undefined;
  }

  async close(): Promise<void> {}

  /** Gemini's API has no speech voice list; these are the prebuilt voices its documentation names. */
  async listVoices(): Promise<TtsVoice[]> {
    return GEMINI_VOICES.map((id) => ({ id, name: id }));
  }

  async synthesize(text: string, voice?: string, _opts?: SynthOptions): Promise<TtsSynthesis> {
    const key = readKey(this.opts.apiKey);
    if (key === undefined) {
      throw new GeminiTtsError(
        'Gemini is selected for speech but the account has no Gemini key. Set it in Settings → Connected services.',
      );
    }
    if (voice === undefined || voice === '') {
      throw new GeminiTtsError(
        'Gemini is selected for speech but no voice is chosen. Pick one in Settings → Voice.',
      );
    }
    const abort = new AbortController();
    let res: Response;
    try {
      res = await this.fetchImpl(this.url, {
        method: 'POST',
        headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: GEMINI_TTS_MODEL,
          input: [{ type: 'user_input', content: [{ type: 'text', text }] }],
          response_format: { type: 'audio', mime_type: 'audio/l16', sample_rate: 24000 },
          generation_config: { speech_config: [{ voice }] },
          stream: true,
        }),
        signal: abort.signal,
      });
    } catch (err) {
      throw new GeminiTtsError(`Gemini request failed: ${(err as Error).message}`);
    }
    if (!res.ok) {
      const why = await refusal(res);
      throwIfProviderLimit('gemini', { status: res.status, text: why });
      throw new GeminiTtsError(`Gemini refused speech: ${why}`);
    }
    if (res.body === null) throw new GeminiTtsError('Gemini returned no audio stream');
    this.opts.logger.info(
      { model: GEMINI_TTS_MODEL, characters: text.length },
      'gemini tts: synthesis started',
    );

    let bytes = 0;
    const counted = async function* (
      source: AsyncIterable<Uint8Array>,
    ): AsyncIterableIterator<Uint8Array> {
      for await (const part of source) {
        bytes += part.length;
        yield part;
      }
    };
    const synthesis = synthesisFromBytes(
      counted(audioDeltas(res.body)),
      abort,
      'Gemini',
      (m) => new GeminiTtsError(m),
    );
    const iterator = synthesis.iterator;
    const onUsage = this.opts.onUsage;
    const now = this.now;
    async function* metered(): AsyncIterableIterator<TtsChunk> {
      yield* iterator;
      const seconds = bytes / BYTES_PER_SECOND;
      onUsage?.({
        kind: 'tts',
        provider: 'gemini',
        model: GEMINI_TTS_MODEL,
        characters: text.length,
        audioSeconds: seconds,
        at: now(),
        usd: ttsAudioUsd('gemini', seconds),
      });
    }
    return { iterator: metered(), cancel: synthesis.cancel };
  }
}

export function createGeminiTts(opts: CreateGeminiTtsOptions): GeminiTtsBackend {
  return new GeminiTtsBackend(opts);
}
