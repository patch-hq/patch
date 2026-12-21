// Shown when the open chat is snoozed, with the one way to wake it early.

import type { JSX } from 'react';
import { type ChatRow, isSnoozed } from '@patch/client';
import { formatWakeAt } from '@patch/wire';
import { api } from '../api/rest.js';
import { useRowAction } from '../lib/useRowAction.js';
import { Banner } from './Banner.js';

export function SnoozedBanner({ row }: { row: ChatRow }): JSX.Element | null {
  const unsnooze = useRowAction('unsnooze', () => api.snoozeChat(row.chatId, null));
  if (!isSnoozed(row)) return null;
  return (
    <Banner
      tone="muted"
      className="banner-chat"
      testId="snoozed-banner"
      actions={
        <button
          type="button"
          className="btn btn-sm"
          data-testid="unsnooze-banner-btn"
          onClick={unsnooze}
        >
          Unsnooze
        </button>
      }
    >
      Snoozed until {formatWakeAt(row.snoozedUntil!)}
    </Banner>
  );
}
