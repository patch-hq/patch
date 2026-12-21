// What a person's archive, pin, snooze or hide does to a chat's row, the moment the server accepts it.

import type { ChatSummary, WireEvent } from '@patch/wire';
import { lifecycleStamps } from './chat-row.js';

/** The row after `event`, or the same row when it changes nothing. Snooze records stay the host's. */
export function applyPersonChange(row: ChatSummary, event: WireEvent, now: number): ChatSummary {
  switch (event.type) {
    case 'chat.archive_request': {
      if (row.status === 'deleted') return row;
      const status = event.archived ? 'archived' : 'active';
      const { archivedAt: _a, deletedAt: _d, ...rest } = row;
      void _a;
      void _d;
      return { ...rest, status, ...lifecycleStamps(row, status, now) };
    }
    case 'chat.pin_request':
      return { ...row, pinned: event.pinned, pinnedAt: event.pinned ? now : null };
    case 'chat.snooze_request':
      return { ...row, snoozedUntil: event.snoozedUntil };
    case 'chat.hide_request':
      return { ...row, hidden: event.hidden };
    default:
      return row;
  }
}
