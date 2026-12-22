// ReminderBanner — shows the chat's reminder at the top of the chat panel
// (patch/todo.md § Features to add — "Reminders — configurable reminder to do /
// not do something. Also at the top as a banner so it's easy for the user to
// see"). The reminder is set from the composer via `/remind <text>` and cleared
// with a bare `/remind`; this banner is the always-visible readout. A small
// clear (×) control removes the reminder (optimistic, reverting + surfacing a
// toast on failure — NO FALLBACK), mirroring the GoalBanner's per-chat pattern.

import type { JSX } from 'react';
import { describeReminderEvery, errorCopy } from '@patch/wire';
import { Banner, BannerDismiss } from './Banner.js';
import { type ChatRow, useChatStore } from '@patch/client';
import { useUiStore } from '../stores/uiStore.js';
import { api } from '../api/rest.js';

export function ReminderBanner({ row }: { row: ChatRow }): JSX.Element | null {
  const setReminder = useChatStore((s) => s.setReminder);
  const pushError = useUiStore((s) => s.pushError);

  const reminder = row.reminder;
  if (reminder === null || reminder.trim() === '') return null;

  async function clearReminder(): Promise<void> {
    const prev = reminder;
    const prevEvery = row.reminderEvery ?? null;
    setReminder(row.chatId, null);
    try {
      await api.setReminder(row.chatId, null);
    } catch (err) {
      setReminder(row.chatId, prev, prevEvery);
      pushError(errorCopy.failed('clear reminder'), { detail: err as Error });
    }
  }

  return (
    <Banner
      tone="muted"
      className="banner-chat"
      testId="reminder-banner"
      actions={
        <BannerDismiss
          label="Clear reminder"
          testId="reminder-clear-btn"
          onClick={() => void clearReminder()}
        />
      }
    >
      <span data-testid="reminder-banner-text">{reminder}</span>
      {row.reminderEvery != null && (
        <>
          {' · '}
          <span data-testid="reminder-banner-every">
            {describeReminderEvery(row.reminderEvery)}
          </span>
        </>
      )}
    </Banner>
  );
}
