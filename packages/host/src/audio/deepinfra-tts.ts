// Kokoro hosted on DeepInfra, a speech-out engine behind the shared TtsBackend
// interface (tts.ts), with the account's DeepInfra key. The same Kokoro model a
// host can run itself, without the download or the CPU.
//
// DeepInfra takes one piece of text per request (it has no streaming input), so
// a reply is spoken through `sentenceReply`: each sentence is a request started
// as soon as it is written, the next ones run while the current one plays, and
// every request's audio streams back as raw PCM16 mono at 24 kHz (Kokoro's own
// rate) as it is made.
//
// The voices are read from DeepInfra's own description of the model, its named
// default first.
//
// NO FALLBACK: no key, no voice, a refusal (bad key, no balance) or a stream
// that dies part-way all throw with DeepInfra's own words.

import type { Logger } from 'pino';
import type { TtsVoice } from '@patch/wire';
import { kokoroVoiceLabel } from '@patch/wire/direct-call';
import { readKey, type KeySource } from './keySource.js';
import { throwIfProviderLimit } from './providerLimits.js';
import {
  bodyBytes,
  sentenceReply,
  synthesisFromBytes,
  type SynthOptions,
  type TtsBackend,
  type TtsReply,
  type TtsSynthesis,
} from './tts.js';
import { ttsCharacterUsd, type SpeechUsage } from './voiceCost.js';

export const DEEPINFRA_API = 'https://api.deepinfra.com';
export const DEEPINFRA_KOKORO_MODEL = 'hexgrad/Kokoro-82M';

export class DeepInfraTtsError extends Error {
  override readonly name = 'DeepInfraTtsError';
}

export interface CreateDeepInfraTtsOptions {
  apiKey: KeySource;
  logger: Logger;
  /** Called once per synthesis, when it is accepted, with what it billed. */
  onUsage?: (usage: SpeechUsage) => void;
  /** Test seams. */
  fetchImpl?: typeof fetch;
  apiUrl?: string;
  now?: () => number;
}

/** DeepInfra's own explanation of a refusal (`{"detail": …}`), or the bare status. */
async function refusal(res: Response): Promise<string> {
  const body = await res.text().catch(() => '');
  let detail = body.slice(0, 300);
  try {
    const j = JSON.parse(body) as { detail?: unknown; error?: { message?: string } };
    if (typeof j.detail === 'string') detail = j.detail;
    else if (j.detail !== undefined) detail = JSON.stringify(j.detail).slice(0, 300);
    else if (j.error?.message) detail = j.error.message;
  } catch {
    // Not JSON: the raw text above stands.
  }
  return `HTTP ${res.status}${detail ? `: ${detail}` : ''}`;
}

/** The voice field of DeepInfra's model description. */
interface ModelDescription {
  in_schema?: { definitions?: { KokoroTtsVoice?: { default?: string; enum?: string[] } } };
}

/**
 * The voices DeepInfra's description of the Kokoro model lists
 * (`GET /models/hexgrad/Kokoro-82M`), its named default first. Throws when it
 * lists none.
 */
export function deepinfraKokoroVoices(body: unknown): TtsVoice[] {
  const field = (body as ModelDescription | null)?.in_schema?.definitions?.KokoroTtsVoice;
  if (!Array.isArray(field?.enum) || field.enum.length === 0) {
    throw new DeepInfraTtsError(
      `DeepInfra's description of ${DEEPINFRA_KOKORO_MODEL} lists no voices`,
    );
  }
  const def = field.default;
  const ids =
    def !== undefined && field.enum.includes(def)
      ? [def, ...field.enum.filter((v) => v !== def)]
      : field.enum;
  return ids.map((id) => ({ id, name: kokoroVoiceLabel(id) }));
}

export class DeepInfraTtsBackend implements TtsBackend {
  readonly id = 'deepinfra' as const;
  private readonly fetchImpl: typeof fetch;
  private readonly apiUrl: string;
  private readonly now: () => number;

  constructor(private readonly opts: CreateDeepInfraTtsOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.apiUrl = opts.apiUrl ?? DEEPINFRA_API;
    this.now = opts.now ?? Date.now;
  }

  isReady(): boolean {
    return readKey(this.opts.apiKey) !== undefined;
  }

  async close(): Promise<void> {}

  /** Kokoro's voices as DeepInfra describes the model, its default first. */
  async listVoices(): Promise<TtsVoice[]> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.apiUrl}/models/${DEEPINFRA_KOKORO_MODEL}`);
    } catch (err) {
      throw new DeepInfraTtsError(`DeepInfra model read failed: ${(err as Error).message}`);
    }
    if (!res.ok) throw new DeepInfraTtsError(`DeepInfra model read refused: ${await refusal(res)}`);
    return deepinfraKokoroVoices(await res.json());
  }

  async synthesize(text: string, voice?: string, _opts?: SynthOptions): Promise<TtsSynthesis> {
    const key = readKey(this.opts.apiKey);
    if (key === undefined) {
      throw new DeepInfraTtsError(
        'Kokoro on DeepInfra is selected for speech but the account has no DeepInfra key. Set it in Settings → Connected services.',
      );
    }
    if (voice === undefined || voice === '') {
      throw new DeepInfraTtsError(
        'Kokoro on DeepInfra is selected for speech but no voice is chosen. Pick one in Settings → Voice.',
      );
    }
    const abort = new AbortController();
    let res: Response;
    try {
      res = await this.fetchImpl(
        `${this.apiUrl}/v1/text-to-speech/${encodeURIComponent(voice)}/stream?output_format=pcm`,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
          body: JSON.stringify({ text, model_id: DEEPINFRA_KOKORO_MODEL, output_format: 'pcm' }),
          signal: abort.signal,
        },
      );
    } catch (err) {
      throw new DeepInfraTtsError(`DeepInfra request failed: ${(err as Error).message}`);
    }
    if (!res.ok) {
      const why = await refusal(res);
      throwIfProviderLimit('deepinfra', { status: res.status, text: why });
      throw new DeepInfraTtsError(`DeepInfra refused speech: ${why}`);
    }
    if (res.body === null) throw new DeepInfraTtsError('DeepInfra returned no audio stream');
    this.opts.onUsage?.({
      kind: 'tts',
      provider: 'deepinfra',
      model: DEEPINFRA_KOKORO_MODEL,
      characters: text.length,
      at: this.now(),
      usd: ttsCharacterUsd('deepinfra', text.length),
    });
    this.opts.logger.info({ characters: text.length }, 'deepinfra tts: synthesis started');
    return synthesisFromBytes(
      bodyBytes(res.body),
      abort,
      'DeepInfra',
      (m) => new DeepInfraTtsError(m),
    );
  }

  /** No streaming input: one request per sentence, the next ones running while the current one plays. */
  openReply(voice?: string, opts?: SynthOptions): TtsReply {
    return sentenceReply((sentence) => this.synthesize(sentence, voice, opts));
  }
}

export function createDeepInfraTts(opts: CreateDeepInfraTtsOptions): DeepInfraTtsBackend {
  return new DeepInfraTtsBackend(opts);
}
