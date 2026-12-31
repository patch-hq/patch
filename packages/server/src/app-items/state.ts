// The state of an app's item, worked out from its chat and its last post.
// Pending comes first: a question stands even while the agent works on, or
// sleeps until a timer.

import { pendingWork, type AppItemEnded, type AppItemState, type ChatSummary } from '@patch/wire';
import type { StoredItem } from './store.js';

/** How long a message counts as work before the chat shows it was taken. */
export const TAKING_MS = 60_000;

const WORKING: ReadonlySet<string> = new Set(['running', 'queued_offline']);
/** The chat itself is stopped on the person: a permission, a question, a sign-in. */
const ASKING: ReadonlySet<string> = new Set(['waiting_for_user', 'waiting_for_sign_in']);
const HALTED: ReadonlySet<string> = new Set(['host_offline', 'failed']);

/** Whether the last post still asks for something. `alone`: the chat has no other item. */
function asks(item: StoredItem, row: ChatSummary, alone: boolean): boolean {
  const last = item.posts.at(-1);
  if (!last || last.needs === null) return false;
  if ((item.answeredAt ?? 0) >= last.at) return false;
  // What the person types in the chat answers its one item; with several it does not say which.
  return !(alone && row.lastUserActivity > last.at);
}

function works(item: StoredItem, row: ChatSummary, now: number): boolean {
  const state = row.chatStatus?.state;
  if (state !== undefined && WORKING.has(state)) return true;
  // What the chat last said is from before the message.
  const sent = item.sentAt ?? 0;
  if (sent > row.lastActivityAt && now - sent < TAKING_MS) return true;
  if (state !== undefined && HALTED.has(state)) return false;
  // Paused at a usage limit: it carries on by itself only when the host says when.
  if (state === 'paused') return row.chatStatus?.limit?.resumeAt !== undefined;
  const { wake, goal, watches, agents } = pendingWork(row);
  return wake !== null || goal !== null || (watches ?? 0) > 0 || (agents ?? 0) > 0;
}

/** Its computer is on its way back, so the chat's own state is not known. */
export const isRestarting = (row: ChatSummary): boolean =>
  row.chatStatus?.state === 'host_restarting';

export function stateOf(
  item: StoredItem,
  row: ChatSummary | undefined,
  { alone, now }: { alone: boolean; now: number },
): AppItemState {
  // Its chat is on its way: the host has not answered yet.
  if (item.start?.sent === false) return 'active';
  if (!row || row.status === 'archived' || row.status === 'deleted') return 'done';
  const state = row.chatStatus?.state;
  if (state !== undefined && ASKING.has(state)) return 'pending';
  // A row written before decision cards has no list of them.
  if ((row.decisions ?? []).length > 0 || asks(item, row, alone)) return 'pending';
  // A restart, the server's or the computer's, says nothing about the work: it is as it was.
  if (isRestarting(row)) return item.was === 'done' ? 'done' : 'active';
  return works(item, row, now) ? 'active' : 'done';
}

/** How the work of an item that is `done` ended. */
export function endedOf(item: StoredItem, row: ChatSummary | undefined): AppItemEnded {
  const message = row?.chatStatus?.message;
  const reason = message === undefined ? {} : { reason: message };
  if (row?.chatStatus?.state === 'failed') return { how: 'failed', ...reason };
  return item.posts.at(-1)?.needs === null ? { how: 'finished' } : { how: 'stopped', ...reason };
}
