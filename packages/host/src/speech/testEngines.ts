// The speech-to-text engine the host's test fixture runs: `speechBackend: mock`
// in host.json. It is an engine like any other in the registry (sttEngines.ts);
// everything that is special about a test host is what this one answers.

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
    voiceKeys: { ...f.voiceKeys, groq: true, elevenlabs: true },
    localEngines: { ...f.localEngines, whisper: true, parakeet: true },
  }),
};
