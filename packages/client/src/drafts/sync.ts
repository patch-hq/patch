// How a draft reaches the server and stays reconciled with it. A draft's text is owned by the server; this
// surface holds a copy it edits, and owes the server every edit it has not confirmed. One synchroniser serves
// each kind of draft: it knows the ids owed, when to send them, and whether an update from the server may
// replace what is on screen.

import { errorCopy, type WireEvent } from '@patch/wire';
import { laneOf, phaseOf, type QueueEntry } from '@patch/outbox';
import { submitChange } from '../changes/submit.js';
import { outbox } from '../delivery/outbox.js';
import { platform } from '../platform.js';
import { draftRefused, storageWorked } from '../lib/storageRefused.js';

/** How long after the last edit the server is told. */
export const DRAFT_SEND_DEBOUNCE_MS = 400;

/** A server update held back because the draft is being typed in. `instead` marks the answer to a write that lost. */
export interface Held<T> {
  value: T | null;
  instead: boolean;
}

export interface DraftSyncOptions {
  /** The outbox lane of draft `id`: its edits are sent in order there, each replacing the one still waiting. */
  lane(id: string): string;
  /** What the server should be told about `id` now: its current state, or its removal. */
  event(id: string): WireEvent;
}

/**
 * The server is the one owner of the order of edits: each write says when the person made the edit, the server keeps
 * the newest, and tells a device whose write lost what it holds instead. So this surface never judges an update
 * against its own clock: while it owes the server an edit it takes no update (the server will answer that edit), and
 * when it owes nothing it takes what the server says, unless the draft is being typed in, when the update waits for
 * the typing to stop.
 */
export function createDraftSync<T>({ lane, event }: DraftSyncOptions) {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** When the person last edited each draft, on this device's clock: sent with the write as `at`. */
  const editedAt = new Map<string, number>();
  const focused = new Set<string>();
  const held = new Map<string, Held<T>>();
  /** Edits being stored in the outbox, which takes a moment: owed all the same. A count, since two can overlap. */
  const storing = new Map<string, number>();

  const inOutbox = (id: string): QueueEntry[] =>
    outbox.inLane(lane(id)).filter((e) => phaseOf(e) !== 'notSent');

  const owes = (id: string): boolean =>
    timers.has(id) || storing.has(id) || inOutbox(id).length > 0;

  const cancel = (id: string): void => {
    clearTimeout(timers.get(id));
    timers.delete(id);
  };

  const flush = (id: string): void => {
    // Anything held predates this edit; the server's answer to it is the state to show.
    held.delete(id);
    storing.set(id, (storing.get(id) ?? 0) + 1);
    const stamped = { ...event(id), at: editedAt.get(id) ?? Date.now() } as WireEvent;
    submitChange('draft.sync', { lane: lane(id), event: stamped })
      .then(storageWorked, (err: unknown) => draftRefused(err, 'draftNotSavedToServer'))
      .finally(() => {
        const left = (storing.get(id) ?? 1) - 1;
        if (left > 0) storing.set(id, left);
        else storing.delete(id);
      });
  };

  /** A local edit of `id` the server has yet to hear: after the debounce, or at once. */
  const owe = (id: string, immediately = false): void => {
    editedAt.set(id, Date.now());
    cancel(id);
    if (immediately) flush(id);
    else
      timers.set(
        id,
        setTimeout(() => {
          timers.delete(id);
          flush(id);
        }, DRAFT_SEND_DEBOUNCE_MS),
      );
  };

  /**
   * Whether an update from the server must wait for this surface's own edits to be answered. The answer to a write
   * that lost (`instead`) is what the server holds in place of that one write, so it is taken unless a newer edit
   * is owed behind it; any other update is taken only when nothing is owed.
   */
  const blocks = (id: string, instead: boolean): boolean =>
    instead ? timers.has(id) || storing.has(id) || inOutbox(id).length > 1 : owes(id);

  return {
    isFocused: (id: string): boolean => focused.has(id),
    owes,
    owe,
    blocks,

    /** The draft is being typed in or not. On blur, returns the server's update held meanwhile, unless an edit is still owed. */
    focus(id: string, on: boolean): Held<T> | undefined {
      const was = focused.has(id);
      if (on) focused.add(id);
      else focused.delete(id);
      if (on || !was) return undefined;
      const update = held.get(id);
      held.delete(id);
      return update && blocks(id, update.instead) ? undefined : update;
    },

    /** Keep a server update for after the typing stops. */
    hold(id: string, value: T | null, instead = false): void {
      held.set(id, { value, instead });
    },

    drop: (id: string): void => void held.delete(id),

    reset(): void {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      editedAt.clear();
      focused.clear();
      held.clear();
      storing.clear();
    },
  };
}

/** A draft change the server refused is said once, and not kept: nothing can make it land. */
function sayRefusedDrafts(): void {
  for (const e of outbox.list()) {
    if (e.kind !== 'change' || e.name !== 'draft.sync' || e.failure === undefined) continue;
    platform().toast.error(errorCopy.title('draftNotSavedToServer'), { detail: e.failure.message });
    outbox.discard(laneOf(e), e.localId);
  }
}

outbox.subscribe((change) => {
  if (change.type === 'failed') sayRefusedDrafts();
});
void outbox.resumed().then(sayRefusedDrafts);
