// What the person changed and the server has not taken yet, laid over the chat rows. The outbox owns the
// changes; this keeps the chat store reading as they left it: a row the server just rewrote is laid over
// again, and a new chat the server does not have yet is a row of its own. A change that is dropped, not
// delivered, puts the server's rows back by asking for the roster.

import { useSyncExternalStore } from 'react';
import { foldChats, outbox, rowsMoved, useChatStore, useQueueStats } from '@patch/client';
import { laneOf, notSentDetail, notSentText, phaseOf, type ChangeEntry } from '@patch/outbox';
import { refreshRoster } from '../lib/rosterRefresh';

/** What a chat's unsent changes say about it, and the first message that waits with them. */
export interface ChangeNote {
  kind: 'starts' | 'notSent';
  /** The message the person wrote into a chat that is not on the server yet. */
  text: string | null;
  /** The whole line saying why the server did not take it, when it did not. */
  line: string | null;
  /** What the server said, shown only under Details. */
  detail: string | null;
  /** The entry to send again or discard. */
  localId: string;
}

const lanes = new Map<string, ChangeEntry[]>();
const texts = new Map<string, string>();
let version = 0;
const listeners = new Set<() => void>();

function noteOf(entries: readonly ChangeEntry[], text: string | null): ChangeNote | null {
  const unsent = entries.find((e) => phaseOf(e) === 'notSent');
  if (unsent) {
    return {
      kind: 'notSent',
      text,
      line: notSentText(unsent),
      detail: notSentDetail(unsent),
      localId: unsent.localId,
    };
  }
  const spawn = entries.find((e) => e.name === 'chat.spawn');
  return spawn ? { kind: 'starts', text, line: null, detail: null, localId: spawn.localId } : null;
}

function index(): void {
  lanes.clear();
  texts.clear();
  for (const e of outbox.list()) {
    if (e.kind === 'turn') {
      if (!texts.has(e.chatId)) texts.set(e.chatId, e.text);
      continue;
    }
    const held = lanes.get(laneOf(e));
    if (held) held.push(e);
    else lanes.set(laneOf(e), [e]);
  }
  version++;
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
    if (held) chats.patchRow(id, row);
    else chats.adoptRow(row);
  }
}

let expiry: ReturnType<typeof setTimeout> | undefined;

/** A change whose hour runs out is not sent without any event, so the server's row comes back at that moment, once. */
function watchExpiry(): void {
  clearTimeout(expiry);
  const next = outbox.stats(true).nextExpiry;
  if (next === null) return;
  expiry = setTimeout(
    () => {
      index();
      if (outbox.list().some((e) => e.kind === 'change' && phaseOf(e) === 'notSent')) {
        void refreshRoster();
      }
      for (const fn of listeners) fn();
      watchExpiry();
    },
    Math.max(0, next - Date.now()) + 1,
  );
}

outbox.subscribe((change) => {
  index();
  if (change.type === 'remove') {
    if (!change.delivered) void refreshRoster();
  } else if (change.type === 'failed') {
    // The row was laid over while the change was held; a refusal is not applied, so the server's own row comes back.
    if (change.entry.kind === 'change') void refreshRoster();
  } else if (change.entry.kind === 'change') {
    lay([change.entry.lane]);
  }
  watchExpiry();
  for (const fn of listeners) fn();
});

rowsMoved.subscribe(({ ids }) => lay(ids.filter((id) => lanes.has(id))));

const subscribe = (fn: () => void): (() => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

/** The note a chat carries for what is held about it: a new chat not yet started, or a change not sent. */
export function useChangeNote(chatId: string): ChangeNote | null {
  // An hour running out is no change in the outbox, so the note is read afresh whenever the queue's own expiry timer fires.
  useQueueStats();
  useSyncExternalStore(subscribe, () => version);
  return noteOf(lanes.get(chatId) ?? [], texts.get(chatId) ?? null);
}
