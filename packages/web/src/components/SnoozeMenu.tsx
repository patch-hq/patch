// SnoozeMenu — the chat header's snooze control (spec/04 § Snooze, spec/14
// § Chat panel header → Snooze).
//
// A clock that opens the Snooze sheet (`SnoozeSheet`), where the wake time is
// chosen. On a chat that is already
// snoozed it is a direct Unsnooze, with no sheet. The unsnooze is optimistic
// and reverts on failure with a toast (NO FALLBACK).

import type { JSX } from 'react';
import { Clock, CircleCheck } from 'lucide-react';
import { type ChatRow, isSnoozed } from '@patch/client';
import { useUiStore } from '../stores/uiStore.js';
import { api } from '../api/rest.js';
import { formatWakeAt } from '@patch/wire';
import { useRowAction } from '../lib/useRowAction.js';

// With `label`, the trigger is a whole-row menu item (icon + text, the same
// `.head-menu-item` its siblings in the ⋯ / hamburger menus use) so the word
// is as clickable as the clock; without it, the icon-only header button.
export function SnoozeMenu({
  row,
  iconSize,
  label,
}: {
  row: ChatRow;
  iconSize: number;
  label?: string;
}): JSX.Element {
  const openSnoozeSheet = useUiStore((s) => s.openSnoozeSheet);
  const snoozed = isSnoozed(row);
  const unsnooze = useRowAction('unsnooze', () => api.snoozeChat(row.chatId, null));

  return (
    <span className={label ? 'snooze-wrap snooze-wrap-row' : 'snooze-wrap'}>
      <button
        type="button"
        className={`${label ? 'head-menu-item' : 'head-action'} ${snoozed ? 'is-snoozed' : ''}`}
        role={label ? 'menuitem' : undefined}
        data-testid="action-snooze"
        aria-label={snoozed ? 'Unsnooze' : 'Snooze chat'}
        title={snoozed ? `Snoozed until ${formatWakeAt(row.snoozedUntil!)}` : 'Snooze'}
        onClick={() =>
          snoozed ? unsnooze() : openSnoozeSheet({ kind: 'chat', chatId: row.chatId })
        }
      >
        <Clock size={iconSize} aria-hidden />
        {label === undefined ? undefined : snoozed ? 'Unsnooze' : label}
      </button>
      {label !== undefined && !snoozed ? (
        <button
          type="button"
          className="head-menu-item"
          role="menuitem"
          data-testid="action-snooze-until-done"
          onClick={() => openSnoozeSheet({ kind: 'chat', chatId: row.chatId })}
        >
          <CircleCheck size={iconSize} aria-hidden />
          Snooze until done
        </button>
      ) : null}
    </span>
  );
}
