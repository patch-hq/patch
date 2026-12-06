// The host's speech stack: speech to text, text to speech and voice activity
// detection. Started once components and provider keys exist; the audio server
// (audioHost.ts) runs on top of it.

import type { VoiceHostFacts } from '@patch/wire/audio';
import { createStt, type Stt, type SttDeps } from './stt.js';
import { createTts, type Tts, type TtsDeps } from './tts.js';
import { createVad, type VadHost } from './vad.js';

export type SpeechDeps = SttDeps & TtsDeps;

export interface Speech {
  readonly stt: Stt;
  readonly tts: Tts;
  readonly vad: VadHost;
  /** Components are ready, or one just settled: each engine follows its component. */
  settle(): void;
  /** A provider key was added or removed. */
  keysChanged(): void;
  facts(f: VoiceHostFacts): VoiceHostFacts;
}

export async function startSpeech(deps: SpeechDeps): Promise<Speech> {
  const stt = await createStt({ ...deps, logger: deps.logger.child({ component: 'whisper' }) });
  const tts = createTts(deps);
  const vad = await createVad(deps);
  return {
    stt,
    tts,
    vad,
    settle() {
      stt.repick();
      tts.onComponentsSettled();
      vad.onComponentsSettled();
    },
    keysChanged() {
      tts.refreshVoices();
      stt.repick();
    },
    facts: stt.facts,
  };
}
