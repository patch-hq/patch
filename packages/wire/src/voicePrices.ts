// What each call-capable voice model costs, in one table (spec/07 § Call cost).
// The host prices a call from it, and the voice catalogue offers only the Live
// and Realtime models that are in it, so a model Settings offers always has a
// price. A model with no entry is not offered; it is never priced by guess.
//
// US dollars per million tokens, the providers' published standard (paid tier)
// rates, read 2026-11-30:
// - Gemini: https://aistudio.google.com/docs/pricing (ai.google.dev/gemini-api/docs/pricing). The
//   page lists no cached-input rate for Live models, so cached tokens are priced as text input.
// - Picture input (a camera or screen frame): Gemini 3 Live $1 per 1M tokens (image/video), Gemini 2.5 native audio $3
//   (its page prices audio and video together); OpenAI $5 (full) and $0.80 (mini).
// - OpenAI: https://developers.openai.com/api/docs/pricing (Realtime & Audio). Cached input is
//   priced at the audio cached rate, the dearer of its two cached rates.

export type VoiceModelProvider = 'gemini' | 'openai';

export interface VoiceModelPrice {
  provider: VoiceModelProvider;
  textIn: number;
  audioIn: number;
  /** Pictures sent into the call: a camera or screen frame. */
  imageIn: number;
  cachedIn: number;
  textOut: number;
  audioOut: number;
}

const gemini = (
  textIn: number,
  audioIn: number,
  textOut: number,
  audioOut: number,
  imageIn: number,
): VoiceModelPrice => ({
  provider: 'gemini',
  textIn,
  audioIn,
  imageIn,
  cachedIn: textIn,
  textOut,
  audioOut,
});
const gemini3Live = gemini(0.75, 3, 4.5, 12, 1);

const openai = (
  textIn: number,
  cachedIn: number,
  textOut: number,
  audioIn: number,
  audioOut: number,
  imageIn: number,
): VoiceModelPrice => ({
  provider: 'openai',
  textIn,
  audioIn,
  imageIn,
  cachedIn,
  textOut,
  audioOut,
});
const realtimeFull = (textOut: number): VoiceModelPrice => openai(4, 0.4, textOut, 32, 64, 5);
const realtimeMini = openai(0.6, 0.3, 2.4, 10, 20, 0.8);

/** Keyed by the model id with any `models/` prefix removed. */
export const VOICE_MODEL_PRICES: Readonly<Record<string, VoiceModelPrice>> = {
  'gemini-2.5-flash-native-audio-preview-12-2025': gemini(0.5, 3, 2, 12, 3),
  'gemini-3.1-flash-live-preview': gemini3Live,
  'gemini-3.8-live': gemini3Live,
  'gemini-3.8-live-extended-thinking': gemini3Live,
  'gpt-realtime-2.1': realtimeFull(24),
  'gpt-realtime-2.1-mini': realtimeMini,
  'gpt-realtime-2': realtimeFull(24),
  'gpt-realtime-1.5': realtimeFull(16),
  'gpt-realtime': realtimeFull(16),
  'gpt-realtime-mini': realtimeMini,
};

export const voiceModelKey = (model: string): string => model.replace(/^models\//, '');

/** The price of a call model, or undefined when the table has none. */
export function voiceModelPrice(model: string): VoiceModelPrice | undefined {
  return VOICE_MODEL_PRICES[voiceModelKey(model)];
}
