// OpenAI text to speech (gpt-4o-mini-tts), a speech-out engine behind the shared
// TtsBackend interface (tts.ts). The speech endpoint streams raw PCM16 mono at
// 24 kHz, so it is handed on as it arrives. Uses the host's OpenAI key — the one
// voice calls already use.
//
// NO FALLBACK: no key, no voice, a refusal (bad key, no credits) or a stream
// that dies part-way all throw with the provider's own words.

import type { Logger } from 'pino';
import { OPENAI_TTS_VOICES } from '@patch/wire/audio';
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

export const OPENAI_SPEECH_URL = 'https://api.openai.com/v1/audio/speech';
export const OPENAI_TTS_MODEL = 'gpt-4o-mini-tts';
/** PCM16 mono at 24 kHz: bytes per second of audio. */
const BYTES_PER_SECOND = 48_000;

export class OpenAiTtsError extends Error {
  override readonly name = 'OpenAiTtsError';
}

export interface CreateOpenAiTtsOptions {
  apiKey: KeySource;
  logger: Logger;
  /** Called once per synthesis, when its audio is complete, with what it billed. */
  onUsage?: (usage: SpeechUsage) => void;
  /** Test seam. */
  fetchImpl?: typeof fetch;
  url?: string;
  now?: () => number;
}

/** OpenAI's own explanation of a refusal: its error code and message, or the bare status. */
async function refusal(res: Response): Promise<{ text: string; errorCode?: string }> {
  const body = await res.text().catch(() => '');
  let detail = body.slice(0, 300);
  let errorCode: string | undefined;
  try {
    const j = JSON.parse(body) as { error?: { message?: string; code?: string; type?: string } };
    if (j.error?.message) detail = j.error.message;
    errorCode = j.error?.code ?? j.error?.type;
  } catch {
    // Not JSON: the raw text above stands.
  }
  return {
    text: `HTTP ${res.status}${detail ? `: ${detail}` : ''}`,
    ...(errorCode !== undefined ? { errorCode } : {}),
  };
}

export class OpenAiTtsBackend implements TtsBackend {
  readonly id = 'openai' as const;
  private readonly fetchImpl: typeof fetch;
  private readonly url: string;
  private readonly now: () => number;

  constructor(private readonly opts: CreateOpenAiTtsOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.url = opts.url ?? OPENAI_SPEECH_URL;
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

  /** OpenAI's API has no speech voice list; these are the ones its documentation names. */
  async listVoices(): Promise<TtsVoice[]> {
    return OPENAI_TTS_VOICES.map((id) => ({ id, name: id }));
  }

  async synthesize(text: string, voice?: string, _opts?: SynthOptions): Promise<TtsSynthesis> {
    const key = readKey(this.opts.apiKey);
    if (key === undefined) {
      throw new OpenAiTtsError(
        'OpenAI is selected for speech but the account has no OpenAI key. Set it in Settings → Connected services.',
      );
    }
    if (voice === undefined || voice === '') {
      throw new OpenAiTtsError(
        'OpenAI is selected for speech but no voice is chosen. Pick one in Settings → Voice.',
      );
    }
    const abort = new AbortController();
    let res: Response;
    try {
      res = await this.fetchImpl(this.url, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: OPENAI_TTS_MODEL,
          voice,
          input: text,
          response_format: 'pcm',
        }),
        signal: abort.signal,
      });
    } catch (err) {
      throw new OpenAiTtsError(`OpenAI request failed: ${(err as Error).message}`);
    }
    if (!res.ok) {
      const why = await refusal(res);
      throwIfProviderLimit('openai', { status: res.status, ...why });
      throw new OpenAiTtsError(`OpenAI refused speech: ${why.text}`);
    }
    if (res.body === null) throw new OpenAiTtsError('OpenAI returned no audio stream');
    this.opts.logger.info(
      { model: OPENAI_TTS_MODEL, characters: text.length },
      'openai tts: synthesis started',
    );

    // Billed by the audio it made, which is only known when the stream ends.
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
      counted(bodyBytes(res.body)),
      abort,
      'OpenAI',
      (m) => new OpenAiTtsError(m),
    );
    const iterator = synthesis.iterator;
    const onUsage = this.opts.onUsage;
    const now = this.now;
    async function* metered(): AsyncIterableIterator<TtsChunk> {
      yield* iterator;
      const seconds = bytes / BYTES_PER_SECOND;
      onUsage?.({
        kind: 'tts',
        provider: 'openai',
        model: OPENAI_TTS_MODEL,
        characters: text.length,
        audioSeconds: seconds,
        at: now(),
        usd: ttsAudioUsd('openai', seconds),
      });
    }
    return { iterator: metered(), cancel: synthesis.cancel };
  }
}

export function createOpenAiTts(opts: CreateOpenAiTtsOptions): OpenAiTtsBackend {
  return new OpenAiTtsBackend(opts);
}
