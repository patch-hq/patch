import { applyEvents, editEntry, editTimeline, type PermissionEnd } from '@patch/wire/rows';
import { chatPlatform } from './persistence.js';
import type { WireEvent } from '@patch/wire';
import type { ChatRow, PendingPermission } from './row.js';
import type { ChatEventEntry } from './types.js';
import type { CommitRows } from './optimistic.js';

interface Slice {
  chats: Record<string, ChatRow>;
  timelines: Record<string, ChatEventEntry[]>;
  sideThreadPermissions: Record<string, PendingPermission[]>;
}

export interface PermissionActions {
  /** Locally resolve a pending permission; `answers` is only for `AskUserQuestion`. */
  resolvePermission(
    chatId: string,
    requestId: string,
    decision: 'approve' | 'deny',
    answers?: Record<string, string>,
    /** `ended`: nobody answered, and why. `fromCache`: replaying the device's own cache, so do not write it back. */
    opts?: { ended?: PermissionEnd | undefined; fromCache?: boolean },
  ): void;
  resolveSideThreadPermission(chatId: string, branchId: string, requestId: string): void;
  /** Move a question card's countdown to the host's reset deadline. */
  updatePermissionExpiry(
    chatId: string,
    requestId: string,
    expiry: { at: number; windowMs: number },
  ): void;
  /** Drop pending permissions before a history read: the replay is the authoritative resync. */
  clearPendingPermissions(chatId: string): void;
}

export function permissionActions(
  set: (partial: Partial<Slice>) => void,
  get: () => Slice,
  commit: CommitRows,
): PermissionActions {
  /** The card's transcript after the host-side events that would have changed it. */
  const applyToCard = (chatId: string, event: WireEvent): Partial<Slice> => {
    const { timelines } = get();
    const held = timelines[chatId];
    return held
      ? {
          timelines: {
            ...timelines,
            [chatId]: editTimeline(held, (r) => applyEvents(r, [event], r.facts).state),
          },
        }
      : {};
  };

  return {
    resolvePermission(chatId, requestId, decision, answers, opts) {
      // `chat.permission_response` carries no seq, so the transcript cache keeps the answer beside the request.
      if (opts?.fromCache !== true)
        chatPlatform().persistence.saveResolution(
          chatId,
          requestId,
          decision,
          answers,
          opts?.ended,
        );
      const row = get().chats[chatId];
      if (!row) return;
      commit({
        [chatId]: {
          ...row,
          pendingPermissions: row.pendingPermissions.filter((p) => p.requestId !== requestId),
        },
      });
      set(
        applyToCard(chatId, {
          type: 'chat.permission_response',
          chatId,
          requestId,
          approve: decision === 'approve',
          decision,
          answers,
          ...(opts?.ended === 'expired' ? { by: 'expiry' } : {}),
          ...(opts?.ended === 'withdrawn' ? { withdrawn: true } : {}),
        }),
      );
    },

    resolveSideThreadPermission(chatId, branchId, requestId) {
      const key = `${chatId}::${branchId}`;
      const held = get().sideThreadPermissions[key];
      if (!held) return;
      set({
        sideThreadPermissions: {
          ...get().sideThreadPermissions,
          [key]: held.filter((p) => p.requestId !== requestId),
        },
      });
    },

    updatePermissionExpiry(chatId, requestId, expiry) {
      const held = get().timelines[chatId];
      if (!held) return;
      const next = editTimeline(held, (rows) =>
        editEntry(rows, `p${requestId}`, (e) =>
          e.permissionResolved ? e : { ...e, permissionExpiry: expiry },
        ),
      );
      if (next !== held) set({ timelines: { ...get().timelines, [chatId]: next } });
    },

    clearPendingPermissions(chatId) {
      const row = get().chats[chatId];
      if (!row || row.pendingPermissions.length === 0) return;
      commit({ [chatId]: { ...row, pendingPermissions: [] } });
    },
  };
}
