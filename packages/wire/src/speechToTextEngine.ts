// The speech-to-text engines a host can run (spec/07 § Speech to text). Its own module so
// voiceEngines.ts (the voice agent setups) and audio.ts can both use it without a cycle.

import { openEnum, type Open } from './openEnum.js';

/**
 * What reads speech on a turn-based call (backend `local`), and tidies each
 * dictation phrase (spec/07 § Speech to text): `groq` — Groq Whisper over the
 * network; `whisper` — Whisper on the host; `parakeet` — Parakeet on the host;
 * `elevenlabs` — ElevenLabs Scribe; `deepgram` — Deepgram nova-3. An account setting, not host config. A host
 * that cannot run the chosen one refuses the call and says which.
 */
// Open: this list grows, and an older reader must not refuse a frame using a new value
// (spec/03 § Forward compatibility).
export const SpeechToTextEngine = openEnum(
  ['groq', 'whisper', 'parakeet', 'elevenlabs', 'deepgram'],
  // Always a named engine: there is no automatic choice and no off.
  { refuse: ['auto', 'off'] },
);
/** A value this build knows. A decoded one may also be `UnknownEnumValue`. */
export type SpeechToTextEngine = (typeof SpeechToTextEngine.options)[number];
export const DEFAULT_SPEECH_TO_TEXT: SpeechToTextEngine = 'groq';
export const SPEECH_TO_TEXT_LABEL: Record<SpeechToTextEngine, string> = {
  groq: 'Groq Whisper',
  whisper: 'Whisper on host',
  parakeet: 'Parakeet on host',
  elevenlabs: 'ElevenLabs Scribe',
  deepgram: 'Deepgram',
};

/** The label for a decoded engine, which may be one a newer build added: shown as itself. */
export function speechToTextLabel(engine: Open<SpeechToTextEngine>): string {
  return SpeechToTextEngine.isKnown(engine)
    ? SPEECH_TO_TEXT_LABEL[engine]
    : `${engine} (update this app to use it)`;
}
