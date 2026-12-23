import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { outbox } from '../delivery/outbox.js';
import type { ChatRow } from '../chat/row.js';
import {
  phaseOf,
  notSentReason,
  notSentDetail,
  type OutboxPhase,
  type QueueEntry,
  type QueueStats,
} from '@patch/outbox';
import { useLink } from '../lib/link.js';
import { foldChats } from './fold.js';

const subscribe = (onChange: () => void): (() => void) => outbox.subscribe(onChange);
const version = (): number => outbox.snapshotVersion();

/** Changes whenever anything in the outbox does; the dependency for anything derived from it. */
export const useOutboxVersion = (): number => useSyncExternalStore(subscribe, version);

/**
 * How many changes and turns are held because they cannot go now, how many are not sent, and the moment the next hour
 * ends. It re-reads at that moment, once, so a change turns to not sent on screen without a poll.
 */
export function useQueueStats(): QueueStats {
  const v = useOutboxVersion();
  const [expired, setExpired] = useState(0);
  const linkUp = useLink() === 'up';
  const stats = useMemo(() => outbox.stats(linkUp), [v, expired, linkUp]);
  useEffect(() => {
    if (stats.nextExpiry === null) return;
    const timer = setTimeout(
      () => setExpired((n) => n + 1),
      Math.max(0, stats.nextExpiry - Date.now()) + 1,
    );
    return () => clearTimeout(timer);
  }, [stats.nextExpiry]);
  return stats;
}

export interface ChangeView {
  entry: QueueEntry;
  phase: OutboxPhase;
  /** Why it is not sent: the server's refusal, or that its hour ran out. */
  reason: string | null;
  /** What the server said, for a Details line; never the reason. */
  detail: string | null;
}

/** What is waiting or not sent in one lane (a chat, a job, a view), oldest first. */
export function useLaneChanges(lane: string): ChangeView[] {
  const v = useOutboxVersion();
  const stats = useQueueStats();
  return useMemo(() => {
    const now = Date.now();
    return outbox
      .list()
      .filter((e) => (e.kind === 'turn' ? e.chatId : e.lane) === lane)
      .sort((a, b) => a.at - b.at)
      .map((entry) => ({
        entry,
        phase: phaseOf(entry, now),
        reason: notSentReason(entry, now),
        detail: notSentDetail(entry),
      }));
  }, [v, lane, stats]);
}

/** The chat list with the person's changes still in the outbox applied. */
export function useChatsWithChanges(rows: readonly ChatRow[]): ChatRow[] {
  const v = useOutboxVersion();
  return useMemo(() => foldChats(rows, outbox.list()), [rows, v]);
}

export const sendAgain = (lane: string, localId: string): void => outbox.retry(lane, localId);
export const discardChange = (lane: string, localId: string): void => outbox.discard(lane, localId);
