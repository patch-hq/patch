// The Inbox's list (spec/14 § Inbox): every open decision card, and every chat
// waiting on a reply or holding an open report, in the order they arrived —
// oldest first, so a new one lands at the bottom and nothing moves under the cursor.

import {
  badgeAtRest,
  deriveBadge,
  isHostAway,
  isReservedSpecialThread,
  type DecisionView,
  type ReportView,
} from '@patch/wire';
import type { ChatEventEntry } from '../chat/index.js';
import { isListed, statusOf, type ChatRow } from '../chat/row.js';

/** A chat the user can answer with a reply: finished-unread, or left on a question / report. */
export function awaitsReply(row: ChatRow): boolean {
  if (!listable(row)) return false;
  if (row.statusKind === 'report') return true;
  if (isHostAway(row.chatStatus))
    return !running(row) && (badgeAtRest(row) === 'done' || leftOnQuestion(row));
  // Waiting on the user with no approval pending is the agent's own question:
  // a reply answers it. An approval is not something a reply can grant.
  return deriveBadge(row) === 'done' || asking(row);
}

/** A question the agent declared: it stands on the row whatever its host is doing. */
function leftOnQuestion(row: ChatRow): boolean {
  return row.statusKind === 'question' && row.statusDeclared === true;
}

function asking(row: ChatRow): boolean {
  return row.chatStatus?.state === 'waiting_for_user' && row.pendingPermissions.length === 0;
}

/** Live, visible and not the Manager (a channel thread, not a chat to answer). */
function listable(row: ChatRow): boolean {
  return (
    isListed(row) &&
    row.status === 'active' &&
    row.hidden !== true &&
    !isReservedSpecialThread(row.chatId)
  );
}

export type InboxItem =
  | { kind: 'decision'; key: string; chatId: string; at: number; card: DecisionView }
  /** `reports` are the chat's open ones, oldest first; with none, the card shows its last message. */
  | { kind: 'chat'; key: string; chatId: string; at: number; reports: ReportView[] };

/**
 * Everything waiting on the user, oldest first.
 *
 * A chat has one card however many reports it holds, and none for its last
 * message while a decision card of its own is open: the decision is the question.
 * A report counts whatever its chat's state (a hidden job run's, or a chat
 * this device does not hold): it stands until the user is done with it.
 *
 * `handled` maps a chat the user replied to or cleared onto the `lastSeq` it
 * had then: its message stays out until newer output arrives. `shown` is every
 * chat already listed this visit: one stays (until handled) even after it stops
 * qualifying — opening it beside the list to read it marks it read, and its
 * card must still be there to answer.
 */
export function inboxQueue(
  chats: Record<string, ChatRow>,
  reports: readonly ReportView[],
  handled: Readonly<Record<string, number>>,
  shown: ReadonlySet<string> = new Set(),
): InboxItem[] {
  const items: InboxItem[] = [];
  const byChat = new Map<string, ReportView[]>();
  for (const r of reports) byChat.set(r.chatId, [...(byChat.get(r.chatId) ?? []), r]);
  for (const [chatId, open] of byChat) {
    open.sort((a, b) => a.createdAt - b.createdAt);
    items.push({
      kind: 'chat',
      key: `chat:${chatId}`,
      chatId,
      at: open[0]!.createdAt,
      reports: open,
    });
  }
  for (const row of Object.values(chats)) {
    const { chatId } = row;
    const cards = row.status === 'active' ? (row.decisions ?? []) : [];
    for (const card of cards)
      items.push({
        kind: 'decision',
        key: `decision:${card.id}`,
        chatId,
        at: card.createdAt,
        card,
      });
    if (cards.length > 0 || byChat.has(chatId)) continue;
    const at = handled[chatId];
    if (at !== undefined && row.lastSeq <= at) continue;
    if (awaitsReply(row) || (shown.has(chatId) && listable(row) && !running(row)))
      items.push({
        kind: 'chat',
        key: `chat:${chatId}`,
        chatId,
        at: row.lastUpdated,
        reports: [],
      });
  }
  return items.sort((a, b) => a.at - b.at || a.key.localeCompare(b.key));
}

/** Where the one-at-a-time view stands: on `key`, or, once that item has gone, on the one that took its place. */
export function inboxIndex(
  items: readonly InboxItem[],
  key: string | null,
  lastIndex: number,
): number {
  const found = items.findIndex((i) => i.key === key);
  return found !== -1 ? found : Math.max(0, Math.min(lastIndex, items.length - 1));
}

/** Working or owed a turn. An away host's chat is if a turn was running when it went, or a message is held for it. */
function running(row: ChatRow): boolean {
  const state = statusOf(row);
  if (isHostAway(row.chatStatus))
    return state === 'queued_offline' || typeof row.runningSince === 'number';
  return state !== undefined && state !== 'idle' && state !== 'waiting_for_user';
}

/** The agent's last full message in a transcript, or null if none has loaded. */
export function lastAssistantMessage(timeline: ChatEventEntry[] | undefined): string | null {
  if (!timeline) return null;
  for (let i = timeline.length - 1; i >= 0; i--) {
    const e = timeline[i]!;
    if (e.kind === 'message' && e.role === 'assistant' && e.content) return e.content;
  }
  return null;
}
