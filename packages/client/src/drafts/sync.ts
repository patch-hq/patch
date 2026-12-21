// How a draft reaches the server and stays reconciled with it. A draft's text is owned by the server; this
// surface holds a copy it edits, and owes the server every edit it has not confirmed. One synchroniser serves
// each kind of draft: it knows the ids owed, when to send them, and whether an update from the server may
// replace what is on screen.

import { errorCopy, type WireEvent } from '@patch/wire';
import { NOT_CONNECTED_MESSAGE } from '../connection/connection.js';
import { deliveryPlatform, platform, whenConfigured } from '../platform.js';

/** How long after the last edit the server is told. */
export const DRAFT_SEND_DEBOUNCE_MS = 400;

/** A server update held back because the draft is being typed in. */
export interface Held<T> {
  value: T | null;
  updatedAt: number;
}

export interface DraftSyncOptions {
  /** Where the ids still owed are kept, so a reload does not forget them. */
  pendingKey: string;
  /** Where the ids imported from an older place are kept until the server has been heard on them. */
  importedKey: string;
  /** What the server should be told about `id` now: its current state, or its removal. */
  event(id: string): WireEvent;
  /** Whether `event(id)` is a removal. */
  removing(id: string): boolean;
}

export function createDraftSync<T>({ pendingKey, importedKey, event, removing }: DraftSyncOptions) {
  const pending = new Set<string>();
  const imported = new Set<string>();
  whenConfigured(() => {
    readIds(pendingKey).forEach((id) => pending.add(id));
    readIds(importedKey).forEach((id) => imported.add(id));
  });
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const editedAt = new Map<string, number>();
  const focused = new Set<string>();
  const held = new Map<string, Held<T>>();
  const lastEdit = (id: string): number => editedAt.get(id) ?? 0;

  const saveIds = (key: string, ids: Set<string>): void => {
    try {
      platform().storage.set(key, JSON.stringify([...ids]));
    } catch (err) {
      platform().toast.error(errorCopy.title('draftNotSaved'), { detail: err as Error });
    }
  };
  const savePending = (): void => saveIds(pendingKey, pending);

  const settle = (id: string): void => {
    if (pending.delete(id)) savePending();
    if (imported.delete(id)) saveIds(importedKey, imported);
  };

  const flush = (id: string): void => {
    if (!pending.has(id)) return;
    try {
      deliveryPlatform().send(event(id));
      // A removal is owed until the server says it is done: written into a connection that has already
      // dropped, it is lost, and the draft would come back from the server's list.
      if (!removing(id)) settle(id);
    } catch (err) {
      if ((err as Error).message === NOT_CONNECTED_MESSAGE) return;
      platform().toast.error(errorCopy.title('draftNotSavedToServer'), { detail: err as Error });
    }
  };

  const cancel = (id: string): void => {
    clearTimeout(timers.get(id));
    timers.delete(id);
  };

  /** A local edit of `id` the server has yet to hear: after the debounce, or at once. */
  const owe = (id: string, immediately = false): void => {
    editedAt.set(id, Date.now());
    if (imported.delete(id)) saveIds(importedKey, imported);
    if (!pending.has(id)) {
      pending.add(id);
      savePending();
    }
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
    isFocused: (id: string): boolean => focused.has(id),
    owes: (id: string): boolean => pending.has(id),
    editedAt: lastEdit,

    owe,

    /** The server has told us where `id` stands, so what we owed for it is answered. */
    settle,

    /**
     * The server has listed every draft it holds, `answered`. A draft imported from an older place that it
     * does not hold is owed to it; one it holds is the server's to say, so the server's copy stands.
     */
    reconcile(answered: ReadonlySet<string>): void {
      const unanswered = [...imported].filter((id) => !answered.has(id));
      imported.clear();
      saveIds(importedKey, imported);
      for (const id of unanswered) owe(id);
    },

    /** An edit made after `updatedAt` is still owed: a server update older than it must not replace it. */
    owesNewerEdit: (id: string, updatedAt: number): boolean =>
      pending.has(id) && updatedAt < lastEdit(id),

    /** The link is back: send everything the server never confirmed. */
    resend(): void {
      for (const id of [...pending]) flush(id);
    },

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
      pending.clear();
      imported.clear();
      editedAt.clear();
      focused.clear();
      held.clear();
      platform().storage.remove(pendingKey);
      platform().storage.remove(importedKey);
    },
  };
}

/** A list that cannot be read is told of and read as empty: it only records what to send again or what to settle. */
function readIds(key: string): string[] {
  try {
    const raw = platform().storage.getString(key);
    const parsed: unknown = raw === undefined ? [] : JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch (err) {
    platform().toast.error(errorCopy.title('draftNotSaved'), { detail: err as Error });
    return [];
  }
}
