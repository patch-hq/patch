// The Unread view's predicate, with the row being read held in it (spec/15 §
// View row → Unread). Opening a row marks it read, which would drop it out of the
// view under the user's thumb; it is held, greyed like any read row, until they
// open a DIFFERENT chat. Mirrors the web sidebar's held row, keyed off the same
// `activeChatId`.

import React from 'react';
import { useActiveChatStore } from '../stores/activeChatStore';
import { type ChatRow, isRunning, useChatStore } from '@patch/client';
import { roster, useRosterVersion } from '../stores/rosterIndex';
import { needsAttention } from './attentionQueue';

export function useHeldAttention(enabled: boolean): ((row: ChatRow) => boolean) | null {
  const status = useRosterVersion('status', enabled);
  const activeChatId = useActiveChatStore((s) => s.activeChatId);
  const activeIsWorking = useChatStore((s) =>
    isRunning(activeChatId === null ? undefined : s.chats[activeChatId]),
  );
  const [held, setHeld] = React.useState<string | null>(null);
  const before = React.useRef<ReadonlySet<string>>(new Set());
  React.useEffect(() => {
    const now = new Set(roster.attention());
    if (
      enabled &&
      activeChatId !== null &&
      !activeIsWorking &&
      before.current.has(activeChatId) &&
      !now.has(activeChatId)
    ) {
      setHeld(activeChatId);
    } else if (!enabled || held !== activeChatId || activeIsWorking) {
      setHeld(null);
    }
    before.current = now;
  }, [status, enabled, activeChatId, activeIsWorking, held]);
  return React.useMemo(
    () => (enabled ? (row: ChatRow) => needsAttention(row) || row.chatId === held : null),
    [enabled, held],
  );
}
