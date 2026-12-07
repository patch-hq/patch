// The test fixture's engine (`speechBackend: mock`), registered like any other in sttEngines.ts.

import type { VoiceHostFacts } from '@patch/wire/audio';
import { createWhisper, type WhisperBackend } from '../audio/whisper.js';
import type { SttEngine } from './sttEngines.js';

export const mockSttEngine: SttEngine = {
  build: (host) => createWhisper({ backend: 'mock', logger: host.logger }),
  // The fixture stays the engine it is whatever the account picks.
  pick: () => 'mock',
  // Its one canned reader stands in for every engine, so none needs a key or a model.
  resolve: (_engine, { current }): WhisperBackend => current,
  facts: (f): VoiceHostFacts => ({
    ...f,
    voiceKeys: { ...f.voiceKeys, groq: true, elevenlabs: true, deepgram: true },
    localEngines: { ...f.localEngines, whisper: true, parakeet: true },
  }),
};
