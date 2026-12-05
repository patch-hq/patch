// Whether dictation can run on this device now (spec/07 § Dictation engines):
// the engine this device uses, with the model downloaded or the key / component
// present. The composer's mic and Getting started's "Set up dictation" both read
// it, so they never disagree.

import { useEffect, useState } from 'react';
import { useAccountKeys } from './accountKeys.js';
import { getDesktopBridge } from './desktopBridge.js';
import { LOCAL_DICTATION_TASK } from './localDictationModel.js';
import { ownDictationEngine } from './ownDictation.js';
import { voiceGap } from './voiceReadiness.js';
import { useAppTasksStore } from '../stores/appTasksStore.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { errorCopy } from '@patch/wire';

export interface DictationReadiness {
  engine: ReturnType<typeof ownDictationEngine>;
  /** True when pressing the mic must open the setup window. */
  needsSetup: boolean;
}

export function useDictationReady(hostId?: string): DictationReadiness {
  const engine = usePreferencesStore((s) => ownDictationEngine(s.preferences));
  // The gap below reads the account's keys: re-render when they change.
  useAccountKeys();
  // The local engine's models: unknown (null) until the desktop app answers.
  const [localModelsInstalled, setLocalModelsInstalled] = useState<boolean | null>(null);
  const localTasks = useAppTasksStore((s) => s.tasks.some((t) => t.id === LOCAL_DICTATION_TASK));
  useEffect(() => {
    const stt = getDesktopBridge()?.localStt;
    if (engine !== 'local' || !stt) return;
    let live = true;
    void stt.status().then(
      (st) => live && setLocalModelsInstalled(st.installed),
      (e: Error) =>
        useUiStore
          .getState()
          .pushError(errorCopy.title('speechModelFailed'), { detail: e.message }),
    );
    return () => {
      live = false;
    };
  }, [engine, localTasks]);
  const needsSetup =
    engine === 'local'
      ? !getDesktopBridge()?.localStt || localModelsInstalled === false
      : voiceGap({ feature: 'dictation', engine }, hostId) !== null;
  return { engine, needsSetup };
}
