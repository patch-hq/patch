// DeepInfra speech (spec/07 § DeepInfra): one engine whose models are the
// ones DeepInfra lists, priced as it lists them. This file is the one owner of
// what Patch itself knows about them: the voices and quirks of the models it
// has been taught, how a price reads on screen, and how the four per-model
// engines of earlier builds became one engine with a model.

import { z } from 'zod';

/** What a model costs: per character of text read, or per second of audio heard. */
export const ModelPrice = z.object({
  per: z.enum(['character', 'second']),
  usd: z.number().nonnegative(),
});
export type ModelPrice = z.infer<typeof ModelPrice>;

/** The voice a request names none for: the model's own. */
export const DEEPINFRA_NO_VOICE = 'default';

/**
 * A model Patch knows: its named voices (the API has no preset-voice list, so
 * they are the ones the model's DeepInfra page names; first is the default) and
 * how it answers.
 */
export interface KnownDeepInfraModel {
  voices: readonly string[];
  /**
   * The model ignores `response_format: "pcm"` and answers a run of small WAV
   * files back to back, each with its own header: their samples are taken out of
   * them rather than refusing the audio as a container.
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

const inworld = { voices: INWORLD_VOICES, wavFrames: true } as const;

export const KNOWN_DEEPINFRA_MODELS: Readonly<Record<string, KnownDeepInfraModel>> = {
  'hexgrad/Kokoro-82M': { voices: KOKORO_VOICES },
  'canopylabs/orpheus-3b-0.1-ft': { voices: ORPHEUS_VOICES },
  'inworld-ai/realtime-tts-1.5-mini': inworld,
  'inworld-ai/inworld-tts-1.5-mini': inworld,
  'inworld-ai/realtime-tts-1.5-max': inworld,
  'inworld-ai/inworld-tts-1.5-max': inworld,
  'inworld-ai/realtime-tts-2': inworld,
};

/**
 * The voices a model speaks in: its named ones if Patch knows the model, else
 * the account's: its default and the voices cloned on it (`cloned`, as a host
 * read them from DeepInfra).
 */
export function deepinfraVoicesFor(model: string, cloned: readonly string[]): string[] {
  return [...(KNOWN_DEEPINFRA_MODELS[model]?.voices ?? [DEEPINFRA_NO_VOICE, ...cloned])];
}

/** Dollars as a person reads a rate: no trailing zeros, never scientific. */
function usdText(usd: number): string {
  const digits = usd >= 1 ? 2 : usd >= 0.01 ? 3 : 4;
  return `$${usd
    .toFixed(digits)
    .replace(/(\.\d*?)0+$/, '$1')
    .replace(/\.$/, '')}`;
}

/**
 * How a model's price reads next to its name: `Free` for a model DeepInfra
 * prices at nothing, a million characters for speech, a minute for hearing.
 * An unpriced model says so; it is never shown as free.
 */
export function modelPriceText(price: ModelPrice | undefined): string {
  if (price === undefined) return 'Price unknown';
  if (price.usd === 0) return 'Free';
  return price.per === 'character'
    ? `${usdText(price.usd * 1_000_000)} per 1M characters`
    : `${usdText(price.usd * 60)} per minute`;
}

/** A model as a picker names it: its id and what it costs. */
export function deepinfraModelLabel(
  entry: { modelPrices?: Record<string, ModelPrice> | undefined } | undefined,
  id: string,
): string {
  return `${id} · ${modelPriceText(entry?.modelPrices?.[id])}`;
}
