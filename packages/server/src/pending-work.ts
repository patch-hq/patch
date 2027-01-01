// What a chat has in flight as the server knows it: what its host reports, and the webhook subscriptions and
// watches the server holds for it.

import {
  pendingWork,
  type ArchiveCancelled,
  type ChatInFlight,
  type ChatSummary,
} from '@patch/wire';
import type { SubscriptionStore } from './jobs/webhook/subscriptions.js';

export type ChatSubscriptions = Pick<SubscriptionStore, 'ofChat'>;

export const inFlightOf = (row: ChatSummary, subscriptions: ChatSubscriptions): ChatInFlight =>
  pendingWork({ ...row, subscriptions: subscriptions.ofChat(row.chatId).length });

/** What archiving this chat stops: its in-flight work, plus a turn that is running. */
export function archiveCancelled(
  row: ChatSummary,
  subscriptions: ChatSubscriptions,
): ArchiveCancelled {
  const p = inFlightOf(row, subscriptions);
  return {
    turn: row.chatStatus?.state === 'running',
    wake: p.wake
      ? { fireAt: p.wake.fireAt, ...(p.wake.every !== undefined ? { every: p.wake.every } : {}) }
      : null,
    goal: p.goal,
    watches: p.watches,
    agents: p.agents,
  };
}
