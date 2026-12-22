// What the person changed and the server has not taken yet, laid over the chat rows. The outbox owns the
// changes; this keeps the chat store reading as they left it: a row the server just rewrote is laid over
// again, and a new chat the server does not have yet is a row of its own. A change that is dropped, not
// delivered, puts the server's rows back by asking for the roster.

import { useSyncExternalStore } from 'react';
import { foldChats, outbox, rowsMoved, useChatStore } from '@patch/client';
import { laneOf, notSentDetail, notSentReason, phaseOf, type ChangeEntry } from '@patch/outbox';
import { refreshRoster } from '../lib/rosterRefresh';

/** What a chat's unsent changes say about it, and the first message that waits with them. */
export interface ChangeNote {
  kind: 'starts' | 'notSent';
  /** The message the person wrote into a chat that is not on the server yet. */
  text: string | null;
  /** Why the server did not take it, when it did not. */
  reason: string | null;
  /** What the server said, shown only under Details. */
  detail: string | null;
  /** The entry to send again or discard. */
  localId: string;
}

const lanes = new Map<string, ChangeEntry[]>();
const notes = new Map<string, ChangeNote>();
const listeners = new Set<() => void>();

function noteOf(entries: readonly ChangeEntry[], text: string | null): ChangeNote | null {
  const unsent = entries.find((e) => phaseOf(e) === 'notSent');
  if (unsent) {
    return {
      kind: 'notSent',
      text,
      reason: notSentReason(unsent),
      detail: notSentDetail(unsent),
      localId: unsent.localId,
    };
  }
  const spawn = entries.find((e) => e.name === 'chat.spawn');
  return spawn
    ? { kind: 'starts', text, reason: null, detail: null, localId: spawn.localId }
    : null;
}

function index(): void {
  lanes.clear();
  const texts = new Map<string, string>();
  for (const e of outbox.list()) {
    if (e.kind === 'turn') {
      if (!texts.has(e.chatId)) texts.set(e.chatId, e.text);
      continue;
    }
    const held = lanes.get(laneOf(e));
    if (held) held.push(e);
    else lanes.set(laneOf(e), [e]);
  }
  notes.clear();
  for (const [lane, entries] of lanes) {
    const note = noteOf(entries, texts.get(lane) ?? null);
    if (note) notes.set(lane, note);
  }
}

/** Lay the held changes of `ids` over their rows in the chat store. */
function lay(ids: Iterable<string>): void {
  const chats = useChatStore.getState();
  for (const id of ids) {
    const entries = lanes.get(id);
    if (!entries) continue;
    const held = chats.chats[id];
    const [row] = foldChats(held ? [held] : [], entries);
    if (!row) continue;
    if (!held) chats.ensureChat(id, row.folder);
    chats.patchRow(id, row);
  }
}

outbox.subscribe((change) => {
  index();
  if (change.type === 'remove') {
    if (!change.delivered) void refreshRoster();
  } else if (change.entry.kind === 'change') {
    lay([change.entry.lane]);
  }
  for (const fn of listeners) fn();
});

rowsMoved.subscribe(({ ids }) => lay(ids.filter((id) => lanes.has(id))));

const subscribe = (fn: () => void): (() => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

/** The note a chat carries for what is held about it: a new chat not yet started, or a change not sent. */
export const useChangeNote = (chatId: string): ChangeNote | null =>
  useSyncExternalStore(subscribe, () => notes.get(chatId) ?? null);
