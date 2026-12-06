// Voice activity detection: a fresh Vad per session. Silero loads its
// onnxruntime session once and every session reuses it; a load failure
// aborts boot.

import type { Logger } from 'pino';
import type { HostConfig } from '../config.js';
import { createSileroVadFactory, MockVad, type Vad } from '../audio/vad.js';
import { VoiceComponentMissingError } from '../voiceComponent.js';
import type { VoiceFiles } from './voiceFiles.js';

export interface VadHost {
  readonly makeVad: () => Vad;
  /** The voice component installed or was removed: load or drop its model. */
  onComponentsSettled(): void;
}

export async function createVad(deps: {
  config: Pick<HostConfig, 'audio'>;
  voice: VoiceFiles;
  logger: Logger;
}): Promise<VadHost> {
  const { config, voice, logger } = deps;
  const { vadBackend, vadModelPath } = config.audio;
  // On an installed host with no VAD_MODEL_PATH, the model and onnxruntime come
  // from the voice component: loaded at boot when it is installed, and again
  // when an install settles. Until then a session that needs VAD is refused by
  // name (VoiceComponentMissingError), never run without.
  const fromComponent = vadBackend === 'silero' && voice.isArtifact && vadModelPath === undefined;
  let component: (() => Vad) | undefined;
  const load = async (): Promise<void> => {
    const loc = voice.loc();
    component = await createSileroVadFactory({
      modelPath: loc.vadModel as string,
      nativeDir: loc.nativeDir,
    });
  };
  if (fromComponent && voice.installed()) await load();

  const makeVad: () => Vad =
    vadBackend !== 'silero'
      ? (): Vad => new MockVad()
      : fromComponent
        ? (): Vad => {
            if (component === undefined) throw new VoiceComponentMissingError();
            return component();
          }
        : vadModelPath !== undefined
          ? await createSileroVadFactory({
              modelPath: vadModelPath,
              nativeDir: voice.loc().nativeDir,
            })
          : (): Vad => new MockVad();

  return {
    makeVad,
    onComponentsSettled() {
      if (!fromComponent) return;
      if (!voice.installed()) {
        component = undefined;
      } else if (component === undefined) {
        void load().catch((err: unknown) => {
          logger.error({ err: String(err) }, 'voice component installed but VAD failed to load');
        });
      }
    },
  };
}
