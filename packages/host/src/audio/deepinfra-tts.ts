// DeepInfra text to speech: four models behind the shared TtsBackend interface
// (tts.ts), each its own engine with its own voice and price, all with the
// account's one DeepInfra key. A sentence is one request to DeepInfra's
// OpenAI-compatible speech endpoint asking for `response_format: "pcm"`, and
// the response body streams back as raw PCM16 mono at 24 kHz (the native rate
// of all four models), handed on as it arrives.
//
// The voices are the ones each model's DeepInfra page names (the API has no
// preset-voice list); Chatterbox Turbo has none of its own, only voices cloned
// on the account, which are read from `GET /v1/voices`.
//
// NO FALLBACK: no key, no voice, a refusal (bad key, no credits) or a stream
// that dies part-way, or that opens with a WAV header, all throw with the
// provider's own words.

import type { Logger } from 'pino';
import type { TtsBackendId, TtsVoice } from '@patch/wire';
import { rawPcmOnly, refusalText, wavFramesToPcm } from './http-tts.js';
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

export type DeepInfraTtsId = Extract<TtsBackendId, `deepinfra-${string}`>;

export interface DeepInfraModel {
  id: DeepInfraTtsId;
  /** DeepInfra's model id, sent as `model`. */
  model: string;
  /** The voices the model's page names, first is the default; absent: read from the account's own voices. */
  voices?: readonly string[];
  /**
   * The model ignores `response_format: "pcm"` and answers a run of small WAV
   * files back to back, each with its own header (Inworld): their samples are
   * taken out of them rather than refusing the audio as a container.
   */
  wavFrames?: true;
}

/** Kokoro-82M's English voices (American `a`, British `b`; female `f`, male `m`). */
const KOKORO_VOICES = [
  'af_heart',
  'af_alloy',
  'af_aoede',
  'af_bella',
  'af_jessica',
  'af_kore',
  'af_nicole',
  'af_nova',
  'af_river',
  'af_sarah',
  'af_sky',
  'am_adam',
  'am_echo',
  'am_eric',
  'am_fenrir',
  'am_liam',
  'am_michael',
  'am_onyx',
  'am_puck',
  'am_santa',
  'bf_alice',
  'bf_emma',
  'bf_isabella',
  'bf_lily',
  'bm_daniel',
  'bm_fable',
  'bm_george',
  'bm_lewis',
] as const;

/** Orpheus's eight voices. */
const ORPHEUS_VOICES = ['tara', 'leah', 'jess', 'leo', 'dan', 'mia', 'zac', 'zoe'] as const;

/** The presets Inworld's page names among its 130+; the rest are on its page. */
const INWORLD_VOICES = [
  'Ashley',
  'Blake',
  'Dennis',
  'Diego',
  'Dominus',
  'Elizabeth',
  'Hades',
  'Luna',
  'Pixie',
] as const;

export const DEEPINFRA_MODELS: Record<DeepInfraTtsId, DeepInfraModel> = {
  'deepinfra-kokoro': {
    id: 'deepinfra-kokoro',
    model: 'hexgrad/Kokoro-82M',
    voices: KOKORO_VOICES,
  },
  'deepinfra-chatterbox': { id: 'deepinfra-chatterbox', model: 'ResembleAI/chatterbox-turbo' },
  'deepinfra-orpheus': {
    id: 'deepinfra-orpheus',
    model: 'canopylabs/orpheus-3b-0.1-ft',
    voices: ORPHEUS_VOICES,
  },
  'deepinfra-inworld': {
    id: 'deepinfra-inworld',
    model: 'inworld-ai/realtime-tts-1.5-mini',
    voices: INWORLD_VOICES,
    wavFrames: true,
  },
};

/** Chatterbox's own voice, spoken when no cloned voice is chosen: the request names none. */
export const DEEPINFRA_NO_VOICE = 'default';

export class DeepInfraTtsError extends Error {
  override readonly name = 'DeepInfraTtsError';
}

export interface CreateDeepInfraTtsOptions {
  model: DeepInfraModel;
  apiKey: KeySource;
  logger: Logger;
  /** Called once per synthesis, when its request is made, with what it billed. */
  onUsage?: (usage: SpeechUsage) => void;
  /** Test seams. */
  fetchImpl?: typeof fetch;
  apiUrl?: string;
  now?: () => number;
}

export class DeepInfraTtsBackend implements TtsBackend {
  readonly id: DeepInfraTtsId;
  private readonly fetchImpl: typeof fetch;
  private readonly apiUrl: string;
  private readonly now: () => number;

  constructor(private readonly opts: CreateDeepInfraTtsOptions) {
    this.id = opts.model.id;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.apiUrl = opts.apiUrl ?? DEEPINFRA_API;
    this.now = opts.now ?? Date.now;
  }

  private key(): string {
    const key = readKey(this.opts.apiKey);
    if (key === undefined) {
      throw new DeepInfraTtsError(
        'DeepInfra is selected for speech but the account has no DeepInfra key. Set it in Settings → Connected services.',
      );
    }
    return key;
  }

  /** One request per sentence, the next ones running while the current one plays. */
  openReply(voice?: string, opts?: SynthOptions): TtsReply {
    return sentenceReply((sentence) => this.synthesize(sentence, voice, opts));
  }

  isReady(): boolean {
    return readKey(this.opts.apiKey) !== undefined;
  }

  async close(): Promise<void> {}

  /** The model's named voices; Chatterbox Turbo's are the account's cloned voices after its own default. */
  async listVoices(): Promise<TtsVoice[]> {
    const named = this.opts.model.voices;
    if (named !== undefined) return named.map((id) => ({ id, name: id }));
    const key = this.key();
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.apiUrl}/v1/voices`, {
        headers: { authorization: `Bearer ${key}` },
      });
    } catch (err) {
      throw new DeepInfraTtsError(`DeepInfra voice list failed: ${(err as Error).message}`);
    }
    if (!res.ok) {
      throw new DeepInfraTtsError(
        `DeepInfra voice list refused: ${refusalText(res.status, await res.text().catch(() => ''))}`,
      );
    }
    const body = (await res.json()) as { voices?: { voice_id: string; name: string }[] };
    if (!Array.isArray(body.voices)) {
      throw new DeepInfraTtsError('DeepInfra voice list had no voices');
    }
    return [
      { id: DEEPINFRA_NO_VOICE, name: 'Default voice' },
      ...body.voices.map((v) => ({ id: v.voice_id, name: v.name, category: 'cloned' })),
    ];
  }

  async synthesize(text: string, voice?: string, _opts?: SynthOptions): Promise<TtsSynthesis> {
    const key = this.key();
    if (voice === undefined || voice === '') {
      throw new DeepInfraTtsError(
        `DeepInfra ${this.opts.model.model} is selected for speech but no voice is chosen. Pick one in Settings → Voice.`,
      );
    }
    const abort = new AbortController();
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.apiUrl}/v1/audio/speech`, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: this.opts.model.model,
          input: text,
          ...(voice === DEEPINFRA_NO_VOICE ? {} : { voice }),
          response_format: 'pcm',
        }),
        signal: abort.signal,
      });
    } catch (err) {
      throw new DeepInfraTtsError(`DeepInfra request failed: ${(err as Error).message}`);
    }
    if (!res.ok) {
      const why = refusalText(res.status, await res.text().catch(() => ''));
      throwIfProviderLimit('deepinfra', { status: res.status, text: why });
      throw new DeepInfraTtsError(`DeepInfra refused speech: ${why}`);
    }
    if (res.body === null) throw new DeepInfraTtsError('DeepInfra returned no audio stream');
    this.opts.logger.info(
      { model: this.opts.model.model, characters: text.length },
      'deepinfra tts: synthesis started',
    );
    this.opts.onUsage?.({
      kind: 'tts',
      provider: this.id,
      model: this.opts.model.model,
      characters: text.length,
      at: this.now(),
      usd: ttsCharacterUsd(this.id, text.length),
    });
    const fail = (m: string): DeepInfraTtsError => new DeepInfraTtsError(m);
    const audio = bodyBytes(res.body);
    return synthesisFromBytes(
      this.opts.model.wavFrames === true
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
