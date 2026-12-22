// Shown when the open chat is snoozed, with the one way to wake it early.

import type { JSX } from 'react';
import { type ChatRow, isSnoozed } from '@patch/client';
import { formatWakeAt } from '@patch/wire';
import { unsnoozeChat } from '../lib/chatChanges.js';
import { Banner } from './Banner.js';

export function SnoozedBanner({ row }: { row: ChatRow }): JSX.Element | null {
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
          onClick={() => unsnoozeChat(row.chatId)}
        >
          Unsnooze
        </button>
      }
    >
      Snoozed until {formatWakeAt(row.snoozedUntil!)}
    </Banner>
  );
}
