// A recording the device holds that could not be read: the one owner of what that is and what happens next.
// "Not now" (the host is away) waits for that host and carries on when it returns (the `hostReturned` signal, no
// timer, no sweep). A refusal is a plain sentence kept with Retry and Discard, and the recording stays. Neither holds
// up another recording: each read is its own entry, and screens only draw the entries.

import { createAccountStore } from '../stores/accountStore.js';
import { TryLater } from '@patch/outbox';
import { useChatStore } from '../chat/store.js';
import { asOutboxFailure } from '../delivery/outbox.js';
import { hostReturned } from '../events/presence.js';

export type UnreadState = { kind: 'waiting' } | { kind: 'refused'; sentence: string };

export interface UnreadRead {
  id: string;
  /** What the words were going into, for the line that says it. */
  label: string;
  /** The host whose answer this waits for; null when it is not known, and then any host returning carries it on. */
  hostId: string | null;
  state: UnreadState;
  /** Read it again. */
  retry(): void;
  /** Throw the recording away. */
  discard(): void;
}

/** Why a read failed, by the one rule the outbox uses: a host that is away is "not now", anything else a plain refusal. */
export function readFailure(e: unknown): UnreadState {
  const f = asOutboxFailure(e, 'host');
  return f instanceof TryLater ? { kind: 'waiting' } : { kind: 'refused', sentence: f.message };
}

/** The host a chat lives on, or null when the chat is not known (a new-chat draft has none yet). */
export const hostOfChat = (chatId: string): string | null =>
  useChatStore.getState().chats[chatId]?.hostId ?? null;

export const useUnreadReads = createAccountStore<{ reads: Record<string, UnreadRead> }>(() => ({ reads: {} }));

/** Keep a recording that could not be read, for the screens to draw. */
export function keepUnread(read: UnreadRead): void {
  useUnreadReads.setState((s) => ({ reads: { ...s.reads, [read.id]: read } }));
}

/** Let go of the entry: it was read, discarded, or is being read again. */
export function dropUnread(id: string): void {
  useUnreadReads.setState((s) => {
    const { [id]: _gone, ...reads } = s.reads;
    return { reads };
  });
}

// A host that returns carries on the reads waiting for it, and only those.
hostReturned.subscribe((hostId) => {
  for (const read of Object.values(useUnreadReads.getState().reads)) {
    if (read.state.kind !== 'waiting' || (read.hostId !== null && read.hostId !== hostId)) continue;
    dropUnread(read.id);
    read.retry();
  }
});
