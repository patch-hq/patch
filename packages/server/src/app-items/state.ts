// The state of an app's item, worked out from its chat and its last post.
// Pending comes first: a question stands even while the agent works on, or
// sleeps until a timer.

import { pendingWork, type AppItemEnded, type AppItemState, type ChatSummary } from '@patch/wire';
import type { Subscription } from '../jobs/webhook/subscriptions.js';
import type { StoredItem } from './store.js';

/** How long a message counts as work before the chat shows it was taken. */
export const TAKING_MS = 60_000;

const WORKING: ReadonlySet<string> = new Set(['running', 'queued_offline']);
/** The chat itself is stopped on the person: a permission, a question, a sign-in. */
const ASKING: ReadonlySet<string> = new Set(['waiting_for_user', 'waiting_for_sign_in']);

/** Whether the last post still asks for something. `alone`: the chat has no other item. */
export function asks(
  item: StoredItem,
  row: Pick<ChatSummary, 'lastUserActivity'>,
  alone: boolean,
): boolean {
  const last = item.posts.at(-1);
  if (!last || last.needs === null) return false;
  if ((item.answeredAt ?? 0) >= last.at) return false;
  // What the person types in the chat answers its one item; with several it does not say which.
  return !(alone && row.lastUserActivity > last.at);
}

export interface StateFacts {
  /** The chat has no other item. */
  alone: boolean;
  now: number;
  /** What the chat is subscribed to. */
  subscriptions: readonly Subscription[];
}

function works(item: StoredItem, row: ChatSummary, { now, subscriptions }: StateFacts): boolean {
  const state = row.chatStatus?.state;
  if (state !== undefined && WORKING.has(state)) return true;
  // What the chat last said is from before the message.
  const sent = item.sentAt ?? 0;
  if (sent > row.lastActivityAt && now - sent < TAKING_MS) return true;
  if (state === 'failed') return false;
  // Paused at a usage limit: it carries on by itself only when the host says when.
  if (state === 'paused') return row.chatStatus?.limit?.resumeAt !== undefined;
  // One the chat already had when the item was tied to it is there for something else.
  const forItem = subscriptions.filter((s) => s.createdAt >= (item.tiedAt ?? 0));
  const { wake, goal, watches, agents } = pendingWork({ ...row, subscriptions: forItem.length });
  return wake !== null || goal !== null || (watches ?? 0) > 0 || (agents ?? 0) > 0;
}

/** Its computer is not there, so how the chat itself stands is not known. */
export const isAway = (row: ChatSummary): boolean => row.chatStatus?.away !== undefined;

export function stateOf(
  item: StoredItem,
  row: ChatSummary | undefined,
  facts: StateFacts,
): AppItemState {
  // Its chat is on its way: the host has not answered yet.
  if (item.start?.sent === false) return 'active';
  if (!row || row.status === 'archived' || row.status === 'deleted') return 'done';
  const state = row.chatStatus?.state;
  if (state !== undefined && ASKING.has(state)) return 'pending';
  // A row written before decision cards has no list of them.
  if ((row.decisions ?? []).length > 0 || asks(item, row, facts.alone)) return 'pending';
  // A computer that is away says nothing about the work: what had ended has, and the rest waits for it.
  if (state === 'host_restarting') return item.was === 'done' ? 'done' : 'active';
  if (state === 'host_offline') return item.was === 'done' ? 'done' : 'offline';
  return works(item, row, facts) ? 'active' : 'done';
}

/** How the work of an item that is `done` ended. */
export function endedOf(item: StoredItem, row: ChatSummary | undefined): AppItemEnded {
  const message = row?.chatStatus?.message;
  const reason = message === undefined ? {} : { reason: message };
  if (row?.chatStatus?.state === 'failed') return { how: 'failed', ...reason };
  return item.posts.at(-1)?.needs === null ? { how: 'finished' } : { how: 'stopped', ...reason };
}
