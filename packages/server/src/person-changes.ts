// What a person's archive, delete, pin, snooze or hide does to a chat's row, the moment the server accepts it.

import type { ChatSummary, WireEvent } from '@patch/wire';
import { lifecycleStamps } from './chat-row.js';

function withStatus(row: ChatSummary, status: ChatSummary['status'], now: number): ChatSummary {
  const { archivedAt: _a, deletedAt: _d, ...rest } = row;
  void _a;
  void _d;
  return { ...rest, status, ...lifecycleStamps(row, status, now) };
}

/** The row after `event`, or the same row when it changes nothing. Snooze records stay the host's. */
export function applyPersonChange(row: ChatSummary, event: WireEvent, now: number): ChatSummary {
  switch (event.type) {
    case 'chat.archive_request':
      return row.status === 'deleted'
        ? row
        : withStatus(row, event.archived ? 'archived' : 'active', now);
    case 'chat.delete_request':
      return withStatus(row, event.deleted ? 'deleted' : 'active', now);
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
