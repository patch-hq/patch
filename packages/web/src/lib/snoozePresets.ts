// The snooze sheet's rows at the account's morning and evening hours (Settings → Chats).

import { errorCopy, snoozeChoices, type SnoozeChoice } from '@patch/wire';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import { useUiStore } from '../stores/uiStore.js';

export function currentChoices(): SnoozeChoice[] {
  const p = usePreferencesStore.getState().preferences;
  return snoozeChoices({ morningHour: p.snoozeMorningHour, eveningHour: p.snoozeEveningHour });
}

/** The rows to draw; re-rendered when the account's hours change. */
export function useSnoozeChoices(): SnoozeChoice[] {
  usePreferencesStore((s) => s.preferences.snoozeMorningHour + s.preferences.snoozeEveningHour);
  return currentChoices();
}

/** A row as it resolves at the moment it is chosen, not when it was drawn; `null` (and a toast) if it is no longer offered. */
export function chosenNow(id: SnoozeChoice['id']): SnoozeChoice | null {
  const fresh = currentChoices().find((c) => c.id === id);
  if (!fresh) useUiStore.getState().pushError(errorCopy.title('timeInPast'));
  return fresh ?? null;
}
