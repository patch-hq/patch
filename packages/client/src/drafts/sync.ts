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
import { usePresenceStore } from '../stores/presenceStore.js';

/** How long after the last edit the server is told. */
export const DRAFT_SEND_DEBOUNCE_MS = 400;

/** A server update held back because the draft is being typed in. */
export interface Held<T> {
  value: T | null;
  updatedAt: number;
}

export interface DraftSyncOptions {
  /** The outbox lane of draft `id`: its edits are sent in order there, each replacing the one still waiting. */
  lane(id: string): string;
  /** What the server should be told about `id` now: its current state, or its removal. */
  event(id: string): WireEvent;
}

export function createDraftSync<T>({ lane, event }: DraftSyncOptions) {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const editedAt = new Map<string, number>();
  const focused = new Set<string>();
  const held = new Map<string, Held<T>>();
  /** Edits being stored in the outbox, which takes a moment: owed all the same. A count, since two can overlap. */
  const storing = new Map<string, number>();
  /** The newest edit's time: from memory, and from the outbox entry, which is what remains after a restart. */
  const lastEdit = (id: string): number =>
    Math.max(editedAt.get(id) ?? 0, ...inOutbox(id).map((e) => Math.floor(e.at / 1000)));

  const inOutbox = (id: string): QueueEntry[] =>
    outbox.inLane(lane(id)).filter((e) => phaseOf(e) !== 'notSent');

  const owes = (id: string): boolean =>
    timers.has(id) || storing.has(id) || inOutbox(id).length > 0;

  const cancel = (id: string): void => {
    clearTimeout(timers.get(id));
    timers.delete(id);
  };

  /** The server has told us where `id` stands, so what we owed for it is answered. */
  const settle = (id: string): void => {
    cancel(id);
    for (const e of inOutbox(id)) outbox.discard(lane(id), e.localId);
  };

  const flush = (id: string): void => {
    storing.set(id, (storing.get(id) ?? 0) + 1);
    submitChange('draft.sync', { lane: lane(id), event: event(id) })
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

  return {
    /**
     * `from` is the surface that wrote the change the server is telling us of. When that is this surface and an edit is
     * still owed, it is the echo of an earlier edit of ours: its own answer ends it, and the time the server received
     * it says nothing of whether a later edit here is newer.
     */
    isOwnEcho: (id: string, from: string | undefined): boolean =>
      from !== undefined && from === usePresenceStore.getState().surfaceId && owes(id),

    isFocused: (id: string): boolean => focused.has(id),
    owes,
    editedAt: lastEdit,

    owe,

    /** The server has told us where `id` stands, so what we owed for it is answered. */
    settle,

    /** An edit made after `updatedAt` is still owed: a server update older than it must not replace it. */
    owesNewerEdit: (id: string, updatedAt: number): boolean => owes(id) && updatedAt < lastEdit(id),

    /** The draft is being typed in or not. On blur, returns the held server update when it is newer than the last local edit. */
    focus(id: string, on: boolean): Held<T> | undefined {
      const was = focused.has(id);
      if (on) focused.add(id);
      else focused.delete(id);
      if (on || !was) return undefined;
      const update = held.get(id);
      held.delete(id);
      return update && update.updatedAt > lastEdit(id) ? update : undefined;
    },

    /** Keep a server update for after the typing stops. */
    hold(id: string, value: T | null, updatedAt: number): void {
      held.set(id, { value, updatedAt });
    },

    /** As `hold`, for a live update: unless an edit came after it, it answers what we owed, being maybe the echo of our own send. */
    holdUpdate(id: string, value: T | null, updatedAt: number): void {
      if (updatedAt >= lastEdit(id)) settle(id);
      held.set(id, { value, updatedAt });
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
