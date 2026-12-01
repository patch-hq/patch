// Getting started state: each step with whether it is done or dropped, and
// whether the card shows. Dismissals are account preferences, so they follow
// the person across devices.
import { useCallback } from 'react';
import { usePresenceStore } from '../stores/presenceStore.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import { GUIDE_STEPS, isGuideItemDone, type GuideProgress, type GuideStep } from './guide.js';
import { usePairedPhone } from './usePairedPhone.js';
import { useGuideProgress } from './useGuideProgress.js';
import { useDictationReady } from './useDictationReady.js';

export interface GuideRow {
  step: GuideStep;
  done: boolean;
  dismissed: boolean;
}

export interface GettingStartedState {
  rows: GuideRow[];
  progress: GuideProgress;
  /** Done steps, among those not dropped. */
  doneCount: number;
  /** Steps not dropped. */
  total: number;
  /** The card shows: preferences are loaded, it is not hidden, and a step is still open. */
  visible: boolean;
  dismissStep: (id: string) => Promise<void>;
  hideForGood: () => Promise<void>;
}

export function useGettingStarted(): GettingStartedState {
  const loaded = usePreferencesStore((s) => s.loaded);
  const hidden = usePreferencesStore((s) => s.preferences.introDismissed);
  const dropped = usePreferencesStore((s) => s.preferences.guideStepsDismissed);
  const update = usePreferencesStore((s) => s.update);
  const base = useGuideProgress();
  // The phone's pairing and the second machine are read only while the card can show.
  const phonePaired = usePairedPhone() === true;
  const onlineHosts = usePresenceStore(
    (s) => Object.values(s.hosts).filter((h) => h.online).length,
  );
  // No host has reported yet means the engine's needs cannot be read: not ready,
  // rather than ticking a step that then unticks.
  const reported = usePresenceStore((s) => Object.values(s.hosts).some((h) => h.online && h.host));
  const dictation = useDictationReady();
  const dictationReady = !dictation.needsSetup && (dictation.engine === 'local' || reported);
  const progress: GuideProgress = {
    ...base,
    phonePaired,
    hasOtherMachine: onlineHosts > 1,
    dictationReady,
  };
  const rows = GUIDE_STEPS.map((step) => ({
    step,
    done: isGuideItemDone(step.id, progress),
    dismissed: dropped.includes(step.id),
  }));
  const open = rows.filter((r) => !r.dismissed);
  const doneCount = open.filter((r) => r.done).length;
  const dismissStep = useCallback(
    (id: string) => update({ guideStepsDismissed: [...new Set([...dropped, id])] }),
    [update, dropped],
  );
  const hideForGood = useCallback(() => update({ introDismissed: true }), [update]);
  return {
    rows,
    progress,
    doneCount,
    total: open.length,
    visible: loaded && !hidden && doneCount < open.length,
    dismissStep,
    hideForGood,
  };
}
