// Text to speech for everything that is not a call: spoken alerts, read-aloud
// and the replies a direct call reads out (spec/07 § Speaking with no session
// open). One id per engine, the voice list a host reads from each, and the
// account setting that holds each engine's voice.

import { z } from 'zod';
import { openEnum, type Open } from './openEnum.js';

// Open: engines get added, and an older reader must not refuse a frame naming one.
export const TtsBackendId = openEnum([
  'kokoro',
  'elevenlabs',
  'openai',
  'gemini',
  'deepgram',
  'deepinfra-kokoro',
  'deepinfra-chatterbox',
  'deepinfra-orpheus',
  'deepinfra-inworld',
  'cartesia',
  'google-neural2',
  'google-chirp3',
]);
/** An engine this build knows. A decoded value may also be `UnknownEnumValue`. */
export type TtsBackendId = (typeof TtsBackendId.options)[number];

/** How each engine is named on every screen. */
export const TTS_BACKEND_LABEL: Record<TtsBackendId, string> = {
  kokoro: 'Kokoro (free)',
  elevenlabs: 'ElevenLabs',
  openai: 'OpenAI',
  gemini: 'Gemini',
  deepgram: 'Deepgram Aura-2',
  'deepinfra-kokoro': 'Kokoro (DeepInfra)',
  'deepinfra-chatterbox': 'Chatterbox Turbo (DeepInfra)',
  'deepinfra-orpheus': 'Orpheus (DeepInfra)',
  'deepinfra-inworld': 'Inworld TTS 1.5 Mini (DeepInfra)',
  cartesia: 'Cartesia Sonic',
  'google-neural2': 'Google Neural2',
  'google-chirp3': 'Google Chirp 3 HD',
};

/**
 * A decoded engine as one this build can run. An engine a newer build added is
 * refused, saying so — it is never swapped for another engine.
 */
export function requireKnownTtsBackend(id: Open<TtsBackendId>): TtsBackendId {
  if (TtsBackendId.isKnown(id)) return id;
  throw new Error(
    `The speech engine ${id} was chosen on a newer version of Patch, and this host does not have it. Update this host to use it.`,
  );
}

/**
 * The label for a decoded engine, which may be one a newer build added. An
 * unknown one is shown as itself and says what would make it usable — never as
 * some other engine.
 */
export function ttsBackendLabel(id: Open<TtsBackendId>): string {
  return TtsBackendId.isKnown(id) ? TTS_BACKEND_LABEL[id] : `${id} (update this app to use it)`;
}

/** The provider whose key an engine speaks with; Kokoro runs on the host and needs none. */
export const TTS_BACKEND_PROVIDER = {
  elevenlabs: 'elevenlabs',
  openai: 'openai',
  gemini: 'gemini',
  deepgram: 'deepgram',
  'deepinfra-kokoro': 'deepinfra',
  'deepinfra-chatterbox': 'deepinfra',
  'deepinfra-orpheus': 'deepinfra',
  'deepinfra-inworld': 'deepinfra',
  cartesia: 'cartesia',
  'google-neural2': 'googlecloud',
  'google-chirp3': 'googlecloud',
} as const satisfies Partial<Record<TtsBackendId, string>>;

/** The account setting that holds the voice chosen for each engine. */
export const TTS_VOICE_SETTING = {
  kokoro: 'kokoroVoice',
  elevenlabs: 'elevenLabsVoice',
  openai: 'openaiVoice',
  gemini: 'geminiVoice',
  deepgram: 'deepgramVoice',
  'deepinfra-kokoro': 'deepinfraKokoroVoice',
  'deepinfra-chatterbox': 'deepinfraChatterboxVoice',
  'deepinfra-orpheus': 'deepinfraOrpheusVoice',
  'deepinfra-inworld': 'deepinfraInworldVoice',
  cartesia: 'cartesiaVoice',
  'google-neural2': 'googleNeural2Voice',
  'google-chirp3': 'googleChirp3Voice',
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
// An engine this build does not know is dropped, not an error: a newer host
// adds engines, and an older reader that rejected the whole list was dropped
// from the server (Deepgram, #1485).
export const HostTtsVoices = z.preprocess(
  (raw) =>
    raw !== null && typeof raw === 'object' && !Array.isArray(raw)
      ? Object.fromEntries(Object.entries(raw).filter(([id]) => TtsBackendId.isKnown(id)))
      : raw,
  z.record(TtsBackendId, TtsVoiceList),
);
export type HostTtsVoices = z.output<typeof HostTtsVoices>;
