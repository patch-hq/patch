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

type InFlightRow = Pick<
  ChatSummary,
  'chatId' | 'pendingWake' | 'goalSet' | 'backgroundTasks' | 'runningAgents'
>;

export const inFlightOf = (row: InFlightRow, subscriptions: ChatSubscriptions): ChatInFlight =>
  pendingWork({ ...row, subscriptions: subscriptions.ofChat(row.chatId).length });

/** What archiving this chat stops: its in-flight work, plus a turn that is running. */
export function archiveCancelled(
  row: InFlightRow & Pick<ChatSummary, 'chatStatus'>,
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
