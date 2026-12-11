import { deriveBadge } from '@patch/wire';
// The Triage page's queue (spec/14 § Triage): the chats waiting on a reply, in
// the order they arrived — oldest first, so a new one lands at the bottom and
// the page never reshuffles under the cursor.

import type { ChatEventEntry } from '../stores/chatStore.js';
import { isSpecialThread } from './chatGroups.js';
import { type ChatRow } from '../stores/types.js';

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
  return row.status === 'active' && row.hidden !== true && !isSpecialThread(row.chatId);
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

const HANDLED_KEY = 'patch.triage.handled';

/** The chats replied to or cleared from Triage on this device, by the `lastSeq` they had then. */
export function loadHandled(): Record<string, number> {
  const raw = localStorage.getItem(HANDLED_KEY);
  if (raw === null) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object') throw new Error('not an object');
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) if (typeof v === 'number') out[k] = v;
    return out;
  } catch (e) {
    // A corrupt record only brings cleared cards back; say so and start over.
    console.error('triage: discarding unreadable handled list', e);
    localStorage.removeItem(HANDLED_KEY);
    return {};
  }
}

/** Record one chat as handled at `seq`, dropping entries for chats that no longer exist. */
export function saveHandled(handled: Record<string, number>, live: Record<string, ChatRow>): void {
  const kept: Record<string, number> = {};
  for (const [k, v] of Object.entries(handled)) if (live[k]) kept[k] = v;
  localStorage.setItem(HANDLED_KEY, JSON.stringify(kept));
}
