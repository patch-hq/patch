// What a snooze does on the phone beyond the shared flow: the toast with Undo and the move off the open chat.

import { runSnooze, type SnoozeGoalDeps, type SnoozeRequest } from '@patch/wire';
import { snoozeDeps as shared } from '@patch/client';
import { useUiStore } from '../stores/uiStore';
import { navigateAfterSnooze } from './snoozeNav';

export const snoozeDeps = (): SnoozeGoalDeps =>
  shared({
    toast: (title, undo) => useUiStore.getState().pushSnoozeToast(title, undo),
    leave: navigateAfterSnooze,
  });

export const snooze = (req: SnoozeRequest): void => void runSnooze(snoozeDeps(), req);
