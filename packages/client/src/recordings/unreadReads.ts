// A recording the device holds that could not be read: the one owner of what that is and what happens next.
// "Not now" (no host to read it) waits for ANY host, because a clip has no home: the server tries each linked
// host, so a failure means none was left. It carries on when a host returns or the device is back on the link,
// by the signals the client already has (no timer, no sweep). A refusal is a plain sentence kept with Retry and
// Discard, and the recording stays. Neither holds up another recording: each read is its own entry, and screens
// only draw the entries.

import { createAccountStore } from '../stores/accountStore.js';
import { TryLater } from '@patch/outbox';
import { errorCopy } from '@patch/wire';
import { ApiError } from '../rest/request.js';
import { asOutboxFailure } from '../delivery/outbox.js';
import { hostBack } from '../files/hostAway.js';
import { usePresenceStore } from '../stores/presenceStore.js';

/**
 * `sentence` is the plain title (errorCopy's); `detail` is why, as the server or the engine said it, kept apart as
 * errorCopy does and drawn beside it: empty when nothing was said.
 */
export type UnreadState =
  | { kind: 'waiting' }
  | { kind: 'refused'; sentence: string; detail: string };

export interface UnreadRead {
  id: string;
  /** What the words were going into, for the line that says it. */
  label: string;
  /** The input the words are going into (a chat's id, or a draft's), for the screen that is that input. */
  target: string;
  /** The transcript row standing in for a Send already pressed; a screen that draws that row draws this entry there. */
  row?: string;
  state: UnreadState;
  /** Read it again. */
  retry(): void;
  /** Throw the recording away. */
  discard(): void;
  /** Send was pressed: send once the words have landed. */
  sendWhenRead?(): void;
}

/**
 * Why a read failed. "Not now" is the outbox's rule (`TryLater`, the only waiting); anything else is a refusal told
 * by errorCopy's title for a read, with the reason beside it.
 */
export function readFailure(e: unknown): UnreadState {
  if (asOutboxFailure(e, 'host') instanceof TryLater) return { kind: 'waiting' };
  const human = errorCopy.fromCode(
    e instanceof ApiError
      ? { code: e.code, message: e.detail ?? undefined }
      : { message: (e as Error).message },
    'read',
  );
  return { kind: 'refused', sentence: human.title.text, detail: human.detail };
}

/** A kept recording in one line, for a list of them: what it waits for, or why it was refused. */
export function unreadLine({ label, state }: UnreadRead): string {
  if (state.kind === 'waiting') return `Waiting for a host to read your recording into ${label}`;
  const why = state.detail === '' ? state.sentence : `${state.sentence}: ${state.detail}`;
  return `Your recording into ${label} is kept. ${why}`;
}

export const useUnreadReads = createAccountStore<{ reads: Record<string, UnreadRead> }>(() => ({
  reads: {},
}));

const anyHostOnline = (): boolean =>
  Object.values(usePresenceStore.getState().hosts).some((h) => h.online === true);

/** What waits for a host: one wait for each recording, however often it was tried. */
const waits = new Map<string, () => void>();
/** Recordings already read again at the moment their wait began: not again until something real changes. */
const rechecked = new Set<string>();

/**
 * Read a recording again once a host is there to ask: the one wait, for a kept entry and for a composer's own read.
 * A host that came back while the read was on its way was not seen by anything waiting yet, so it is looked at now:
 * once, since a server that keeps saying no host would otherwise be asked again for ever.
 */
export function waitForHost(id: string, again: () => void): void {
  waits.set(id, again);
  if (rechecked.has(id) || !anyHostOnline()) return;
  rechecked.add(id);
  queueMicrotask(() => {
    if (waits.get(id) !== again) return;
    waits.delete(id);
    again();
  });
}

/** The recording is being read, or is gone: a host's return is nothing to it. */
export function stopWaiting(id: string): void {
  waits.delete(id);
}

/** Keep a recording that could not be read, for the screens to draw. */
export function keepUnread(read: UnreadRead): void {
  useUnreadReads.setState((s) => ({ reads: { ...s.reads, [read.id]: read } }));
  if (read.state.kind !== 'waiting') return;
  waitForHost(read.id, () => {
    // Gone when another account signed in.
    if (useUnreadReads.getState().reads[read.id] !== read) return;
    dropUnread(read.id);
    read.retry();
  });
}

/** Let go of the entry: it was read, discarded, or is being read again. */
export function dropUnread(id: string): void {
  stopWaiting(id);
  useUnreadReads.setState((s) => {
    const { [id]: _gone, ...reads } = s.reads;
    return { reads };
  });
}

function wake(): void {
  if (!anyHostOnline()) return;
  const due = [...waits];
  waits.clear();
  for (const [id, again] of due) {
    rechecked.delete(id);
    again();
  }
}

// A host returning is the client's one statement of it (`hostBack`: the greeting's roster counts, as the device
// may have been away when the host came back); so is the device coming back on the link.
hostBack.subscribe(wake);
let linked = usePresenceStore.getState().connection === 'connected';
usePresenceStore.subscribe((s) => {
  const now = s.connection === 'connected';
  if (now && !linked) wake();
  linked = now;
});
