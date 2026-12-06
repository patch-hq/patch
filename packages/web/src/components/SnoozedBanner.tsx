// SnoozedBanner — shown in the chat panel when the open chat is snoozed
// (spec/04 § Snooze, spec/14 § Chat lifecycle → Snooze).
//
// A snoozed chat still opens and still runs, but it is silent until it comes
// back. So the panel names the wake time rather than hiding anything, and
// carries the same Unsnooze the Snoozed section offers. Optimistic clear,
// reverting + toasting on failure (NO FALLBACK).

import type { JSX } from 'react';
import { Clock } from 'lucide-react';
import { useChatStore } from '../stores/chatStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { api } from '../api/rest.js';
import { isSnoozed } from '../stores/types.js';
import type { ChatRow } from '../stores/types.js';
import { formatWakeTime } from './SnoozeMenu.js';
import { errorCopy } from '@patch/wire';

export function SnoozedBanner({ row }: { row: ChatRow }): JSX.Element | null {
  const patchRow = useChatStore((s) => s.patchRow);
  const pushError = useUiStore((s) => s.pushError);

  if (!isSnoozed(row)) return null;

  async function unsnooze(): Promise<void> {
    const was = row.snoozedUntil;
    patchRow(row.chatId, { snoozedUntil: null });
    try {
      await api.snoozeChat(row.chatId, null);
    } catch (err) {
      patchRow(row.chatId, { snoozedUntil: was });
      pushError(errorCopy.failed('unsnooze'), { detail: (err as Error).message });
    }
  }

  return (
    <div className="archived-banner" data-testid="snoozed-banner" role="status">
      <span className="archived-banner-label">
        <Clock size={14} aria-hidden />
        Snoozed until {formatWakeTime(row.snoozedUntil!, row.goal !== null)}
      </span>
      <button
        type="button"
        className="archived-unarchive-btn"
        data-testid="unsnooze-banner-btn"
        onClick={() => void unsnooze()}
      >
        Unsnooze
      </button>
    </div>
  );
}
