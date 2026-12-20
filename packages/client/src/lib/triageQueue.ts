// The Triage page's queue (spec/14 § Triage): the chats waiting on a reply, in
// the order they arrived — oldest first, so a new one lands at the bottom and
// the page never reshuffles under the cursor.

import { deriveBadge, isReservedSpecialThread } from '@patch/wire';
import type { ChatEventEntry } from '../chat/index.js';
import type { ChatRow } from '../chat/row.js';

/** A chat the user can answer with a reply: finished-unread, or left on a question / report. */
export function awaitsReply(row: ChatRow): boolean {
  if (!listable(row)) return false;
  // Waiting on the user with no approval pending is the agent's own question:
  // a reply answers it. An approval is not something a reply can grant.
  return deriveBadge(row) === 'done' || asking(row) || row.statusKind === 'report';
}

function asking(row: ChatRow): boolean {
  return row.chatStatus?.state === 'waiting_for_user' && row.pendingPermissions.length === 0;
}

/** Live, visible and not the Manager (a channel thread, not a chat to answer). */
function listable(row: ChatRow): boolean {
  return row.status === 'active' && row.hidden !== true && !isReservedSpecialThread(row.chatId);
}

/** Why a chat is waiting, as its card's chip says it. */
export function triageReason(row: ChatRow): 'Question' | 'Report' | 'Done' {
  if (asking(row)) return 'Question';
  if (row.statusKind === 'report') return 'Report';
  return 'Done';
}

/**
 * Chats awaiting a reply, oldest first.
 *
 * `handled` maps a chat the user replied to or cleared onto the `lastSeq` it
 * had then: it stays out until newer output arrives. `shown` is every chat
 * already on the page this visit: one stays (until handled) even after it
 * stops qualifying — opening it beside the list to read it marks it read, and
 * its card must still be there to answer.
 */
export function triageQueue(
  chats: Record<string, ChatRow>,
  handled: Readonly<Record<string, number>>,
  shown: ReadonlySet<string> = new Set(),
): ChatRow[] {
  return Object.values(chats)
    .filter((r) => {
      const at = handled[r.chatId];
      if (at !== undefined && r.lastSeq <= at) return false;
      return awaitsReply(r) || (shown.has(r.chatId) && listable(r) && !running(r));
    })
    .sort((a, b) => a.lastUpdated - b.lastUpdated || a.chatId.localeCompare(b.chatId));
}

function running(row: ChatRow): boolean {
  const state = row.chatStatus?.state;
  return state !== undefined && state !== 'idle' && state !== 'waiting_for_user';
}

/** The agent's last full message in a transcript, or null if none has loaded. */
export function lastAssistantMessage(timeline: ChatEventEntry[] | undefined): string | null {
  if (!timeline) return null;
  for (let i = timeline.length - 1; i >= 0; i--) {
    const e = timeline[i]!;
    if (e.kind === 'message' && e.role === 'assistant' && (e.content ?? '') !== '') {
      return e.content ?? null;
    }
  }
  return null;
}
