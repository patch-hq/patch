// Text to speech for everything that is not a call: spoken alerts, read-aloud
// and the replies a direct call reads out (spec/07 § Speaking with no session
// open). One id per engine, the voice list a host reads from each, and the
// account setting that holds each engine's voice.

import { z } from 'zod';

export const TtsBackendId = z.enum([
  'kokoro',
  'elevenlabs',
  'openai',
  'gemini',
  'deepgram',
  'deepinfra',
]);
export type TtsBackendId = z.infer<typeof TtsBackendId>;

/** How each engine is named on every screen. */
export const TTS_BACKEND_LABEL: Record<TtsBackendId, string> = {
  kokoro: 'Kokoro (free)',
  elevenlabs: 'ElevenLabs',
  openai: 'OpenAI',
  gemini: 'Gemini',
  deepgram: 'Deepgram Aura-2',
  deepinfra: 'Kokoro (DeepInfra)',
};

/** The provider whose key an engine speaks with; Kokoro runs on the host and needs none. */
export const TTS_BACKEND_PROVIDER = {
  elevenlabs: 'elevenlabs',
  openai: 'openai',
  gemini: 'gemini',
  deepgram: 'deepgram',
  deepinfra: 'deepinfra',
} as const satisfies Partial<Record<TtsBackendId, string>>;

/** The account setting that holds the voice chosen for each engine. */
export const TTS_VOICE_SETTING = {
  kokoro: 'kokoroVoice',
  elevenlabs: 'elevenLabsVoice',
  openai: 'openaiVoice',
  gemini: 'geminiVoice',
  deepgram: 'deepgramVoice',
  deepinfra: 'deepinfraVoice',
} as const satisfies Record<TtsBackendId, string>;

/** One voice an engine can speak in. */
export const TtsVoice = z.object({
  id: z.string().min(1),
  name: z.string(),
  category: z.string().optional(),
});
export type TtsVoice = z.infer<typeof TtsVoice>;

/** What a host read of an engine's voices: the list, or why it could not be read. */
export const TtsVoiceList = z.union([
  z.object({ voices: z.array(TtsVoice) }),
  z.object({ error: z.string() }),
]);
export type TtsVoiceList = z.infer<typeof TtsVoiceList>;

/** Every engine's voice list as a host reports it; an engine it cannot list is absent. */
export const HostTtsVoices = z.record(TtsBackendId, TtsVoiceList);
export type HostTtsVoices = z.infer<typeof HostTtsVoices>;
