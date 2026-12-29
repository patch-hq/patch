import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { outbox, sendRefusedAgain } from '../delivery/outbox.js';
import { useChatStore } from '../chat/store.js';
import type { ChatRow } from '../chat/row.js';
import {
  phaseOf,
  notSentText,
  notSentDetail,
  type OutboxPhase,
  type QueueEntry,
  type QueueStats,
} from '@patch/outbox';
import { useLink } from '../lib/link.js';
import { linkSuspect } from '../rest/hold.js';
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
  /** The whole line saying why it is not sent: the server's refusal, or that its hour ran out. */
  line: string | null;
  /** What the server said, for a Details line; never the reason. */
  detail: string | null;
}

/** What is waiting or not sent in one lane (a chat, a job, a view), oldest first; a chat's own lanes (its Stop, its answers) are part of it. */
export function useLaneChanges(lane: string): ChangeView[] {
  const v = useOutboxVersion();
  const stats = useQueueStats();
  return useMemo(() => {
    const now = Date.now();
    return outbox
      .list()
      .filter((e) => {
        const own = e.kind === 'turn' ? e.chatId : e.lane;
        return own === lane || own.startsWith(`${lane}/`);
      })
      .sort((a, b) => a.at - b.at)
      .map((entry) => ({
        entry,
        phase: phaseOf(entry, now),
        line: notSentText(entry, now),
        detail: notSentDetail(entry),
      }));
  }, [v, lane, stats]);
}

/** The chat list with the person's changes still in the outbox applied. */
export function useChatsWithChanges(rows: readonly ChatRow[]): ChatRow[] {
  const v = useOutboxVersion();
  // An hour running out is no change in the outbox: the queue's own expiry timer re-reads it.
  const stats = useQueueStats();
  return useMemo(() => foldChats(rows, outbox.list()), [rows, v, stats]);
}

/** Send an entry again under its own id; the link is asked to prove itself, since a send that gets no answer may be on a dead one. */
export function sendAgain(lane: string, localId: string): void {
  linkSuspect.emit();
  if (outbox.get(lane, localId)) outbox.retry(lane, localId);
  else void sendRefusedAgain(lane, localId);
}

/** Drop what was not sent: the outbox's entry, or the message the chat refused, which only the transcript holds. */
export function discardChange(lane: string, localId: string): void {
  outbox.discard(lane, localId);
  useChatStore.getState().removeLocalMessage(lane, localId);
}
