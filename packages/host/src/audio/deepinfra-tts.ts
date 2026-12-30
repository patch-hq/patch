// DeepInfra text to speech behind the shared TtsBackend interface: one engine
// whose model is any one DeepInfra lists, with the account's one DeepInfra key.
// A sentence is one request to DeepInfra's OpenAI-compatible speech endpoint
// asking for `response_format: "pcm"`, and the response body streams back as
// raw PCM16 mono at 24 kHz, handed on as it arrives.
//
// The voices of a model Patch knows are the ones its DeepInfra page names (the
// API has no preset-voice list); any other model speaks its own default voice or
// a voice cloned on the account, read from `GET /v1/voices` (wire's
// `deepinfraVoicesFor`).
//
// NO FALLBACK: no key, no model, no voice, a refusal (bad key, no credits, a
// model that cannot speak the request) or a stream that dies part-way, or that
// opens with a WAV header, all throw with the provider's own words.

import { providerFetch } from './providerRefusal.js';
import type { Logger } from 'pino';
import {
  DEEPINFRA_NO_VOICE,
  KNOWN_DEEPINFRA_MODELS,
  deepinfraVoicesFor,
  type ModelPrice,
  type TtsVoice,
} from '@patch/wire';
import { rawPcmOnly, wavFramesToPcm } from './http-tts.js';
import { hasKey, readKey, type KeySource } from './keySource.js';
import {
  bodyBytes,
  sentenceReply,
  synthesisFromBytes,
  type SynthOptions,
  type TtsBackend,
  type TtsReply,
  type TtsSynthesis,
} from './tts.js';
import type { SpeechPrices, SpeechUsage } from './voiceCost.js';

export const DEEPINFRA_API = 'https://api.deepinfra.com';

export const DEEPINFRA_TTS_ID = 'deepinfra';

export class DeepInfraTtsError extends Error {
  override readonly name = 'DeepInfraTtsError';
}

export interface CreateDeepInfraTtsOptions {
  /** The model the account speaks with; `undefined` until one is chosen. A request may name its own. */
  model: () => string | undefined;
  /** What DeepInfra currently charges for a model, from the host's catalog read. */
  prices: SpeechPrices;
  apiKey: KeySource;
  logger: Logger;
  /** Called once per synthesis, when its request is made, with what it billed. */
  onUsage?: (usage: SpeechUsage) => void;
  /** Test seams. */
  fetchImpl?: typeof fetch;
  apiUrl?: string;
  now?: () => number;
}

/** A model's price per character, `null` when DeepInfra lists none or prices it by something else. */
function characterRate(price: ModelPrice | undefined): number | null {
  return price?.per === 'character' ? price.usd : null;
}

export class DeepInfraTtsBackend implements TtsBackend {
  readonly id = DEEPINFRA_TTS_ID;
  private readonly fetchImpl: typeof fetch;
  private readonly apiUrl: string;
  private readonly now: () => number;

  constructor(private readonly opts: CreateDeepInfraTtsOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.apiUrl = opts.apiUrl ?? DEEPINFRA_API;
    this.now = opts.now ?? Date.now;
  }

  private async key(): Promise<string> {
    const key = await readKey(this.opts.apiKey);
    if (key === undefined) {
      throw new DeepInfraTtsError(
        'DeepInfra is selected for speech but the account has no DeepInfra key. Set it in Settings → Connected services.',
      );
    }
    return key;
  }

  private modelFor(opts?: SynthOptions): string {
    const model = opts?.model ?? this.opts.model();
    if (model === undefined) {
      throw new DeepInfraTtsError(
        'DeepInfra is selected for speech but no model is chosen. Pick one in Settings → Voice.',
      );
    }
    return model;
  }

  /** One request per sentence, the next ones running while the current one plays. */
  openReply(voice?: string, opts?: SynthOptions): TtsReply {
    const model = this.modelFor(opts);
    const reply = sentenceReply((sentence) => this.synthesize(sentence, voice, { ...opts, model }));
    return { ...reply, model, usdPerCharacter: characterRate(this.opts.prices(model)) };
  }

  isReady(): boolean {
    return hasKey(this.opts.apiKey);
  }

  async close(): Promise<void> {}

  /**
   * The voices the account's chosen model speaks in: its named ones if Patch
   * knows the model, else its default and the voices cloned on the account.
   */
  async listVoices(): Promise<TtsVoice[]> {
    const model = this.opts.model();
    const known = model === undefined ? undefined : KNOWN_DEEPINFRA_MODELS[model]?.voices;
    if (known !== undefined) return known.map((id) => ({ id, name: id }));
    const key = await this.key();
    const res = await providerFetch('DeepInfra', this.fetchImpl, `${this.apiUrl}/v1/voices`, {
      headers: { authorization: `Bearer ${key}` },
    });
    const body = (await res.json()) as { voices?: { voice_id: string; name: string }[] };
    if (!Array.isArray(body.voices)) {
      throw new DeepInfraTtsError('DeepInfra voice list had no voices');
    }
    const cloned = body.voices;
    const ids = deepinfraVoicesFor(
      '',
      cloned.map((v) => v.voice_id),
    );
    return ids.map((id) => {
      const voice = cloned.find((v) => v.voice_id === id);
      return voice ? { id, name: voice.name, category: 'cloned' } : { id, name: 'Default voice' };
    });
  }

  async synthesize(text: string, voice?: string, opts?: SynthOptions): Promise<TtsSynthesis> {
    const key = await this.key();
    const model = this.modelFor(opts);
    if (voice === undefined || voice === '') {
      throw new DeepInfraTtsError(
        `DeepInfra ${model} is selected for speech but no voice is chosen. Pick one in Settings → Voice.`,
      );
    }
    const abort = new AbortController();
    const res = await providerFetch('DeepInfra', this.fetchImpl, `${this.apiUrl}/v1/audio/speech`, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model,
        input: text,
        ...(voice === DEEPINFRA_NO_VOICE ? {} : { voice }),
        response_format: 'pcm',
      }),
      signal: abort.signal,
    });
    if (res.body === null) throw new DeepInfraTtsError('DeepInfra returned no audio stream');
    this.opts.logger.info({ model, characters: text.length }, 'deepinfra tts: synthesis started');
    const rate = characterRate(this.opts.prices(model));
    this.opts.onUsage?.({
      kind: 'tts',
      provider: this.id,
      model,
      characters: text.length,
      at: this.now(),
      usd: rate === null ? null : text.length * rate,
    });
    const fail = (m: string): DeepInfraTtsError => new DeepInfraTtsError(m);
    const audio = bodyBytes(res.body);
    return synthesisFromBytes(
      KNOWN_DEEPINFRA_MODELS[model]?.wavFrames === true
        ? wavFramesToPcm(audio, 24_000, 'DeepInfra', fail)
        : rawPcmOnly(audio, 'DeepInfra', fail),
      abort,
      'DeepInfra',
      (m) => new DeepInfraTtsError(m),
    );
  }
}

export function createDeepInfraTts(opts: CreateDeepInfraTtsOptions): DeepInfraTtsBackend {
  return new DeepInfraTtsBackend(opts);
}
