// What a snooze does on the phone beyond the shared flow: the toast with Undo and the move off the open chat.

import { runSnooze, type SnoozeGoalDeps, type SnoozeRequest } from '@patch/wire';
import { snoozeDeps as shared, submitChange } from '@patch/client';
import { useUiStore } from '../stores/uiStore';
import { navigateAfterSnooze } from './snoozeNav';

export const snoozeDeps = (): SnoozeGoalDeps => ({
  ...shared({
    toast: (title, undo) => useUiStore.getState().pushSnoozeToast(title, undo),
    leave: navigateAfterSnooze,
  }),
  request: (chatId, until, setId, waitForSet) =>
    submitChange('chat.snooze', {
      chatId,
      snoozedUntil: until,
      ...(setId ? { setId } : {}),
      ...(waitForSet ? { waitForSet } : {}),
    }),
});
export const snooze = (req: SnoozeRequest): void => void runSnooze(snoozeDeps(), req);
