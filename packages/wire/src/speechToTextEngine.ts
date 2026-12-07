// The speech-to-text engines a host can run (spec/07 § Speech to text). Its own module so
// voiceEngines.ts (the voice agent setups) and audio.ts can both use it without a cycle.

import { z } from 'zod';

/**
 * What reads speech on a turn-based call (backend `local`), and tidies each
 * dictation phrase (spec/07 § Speech to text): `groq` — Groq Whisper over the
 * network; `whisper` — Whisper on the host; `parakeet` — Parakeet on the host;
 * `elevenlabs` — ElevenLabs Scribe; `deepgram` — Deepgram nova-3. An account setting, not host config. A host
 * that cannot run the chosen one refuses the call and says which.
 */
export const SpeechToTextEngine = z.enum(['groq', 'whisper', 'parakeet', 'elevenlabs', 'deepgram']);
export type SpeechToTextEngine = z.infer<typeof SpeechToTextEngine>;
export const DEFAULT_SPEECH_TO_TEXT: SpeechToTextEngine = 'groq';
export const SPEECH_TO_TEXT_LABEL: Record<SpeechToTextEngine, string> = {
  groq: 'Groq Whisper',
  whisper: 'Whisper on host',
  parakeet: 'Parakeet on host',
  elevenlabs: 'ElevenLabs Scribe',
  deepgram: 'Deepgram',
};
