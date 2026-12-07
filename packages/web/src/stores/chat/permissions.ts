import { saveResolution } from '../../lib/transcriptCache.js';
import type { ChatRow, PendingPermission } from '../types.js';
import type { ChatEventEntry } from './types.js';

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
    /** Set when replaying the device's own cache: do not write it back. */
    opts?: { fromCache?: boolean },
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
): PermissionActions {
  const mapPermission = (
    chatId: string,
    requestId: string,
    fn: (e: ChatEventEntry) => ChatEventEntry,
  ): Partial<Slice> => {
    const { timelines } = get();
    const list = timelines[chatId];
    if (!list) return {};
    const next = list.map((e) =>
      e.kind === 'permission' && e.requestId === requestId ? fn(e) : e,
    );
    return { timelines: { ...timelines, [chatId]: next } };
  };

  return {
    resolvePermission(chatId, requestId, decision, answers, opts) {
      // `chat.permission_response` carries no seq, so the transcript cache keeps the answer beside the request.
      if (opts?.fromCache !== true) void saveResolution(chatId, requestId, decision, answers);
      const row = get().chats[chatId];
      if (!row) return;
      set({
        chats: {
          ...get().chats,
          [chatId]: {
            ...row,
            pendingPermissions: row.pendingPermissions.filter((p) => p.requestId !== requestId),
          },
        },
        ...mapPermission(chatId, requestId, (e) =>
          e.permissionResolved === 'approve' && decision === 'deny'
            ? { ...e, permissionCancelled: true }
            : {
                ...e,
                permissionResolved: decision,
                ...(answers !== undefined ? { permissionAnswers: answers } : {}),
              },
        ),
      });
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
      set(
        mapPermission(chatId, requestId, (e) =>
          e.permissionResolved ? e : { ...e, permissionExpiry: expiry },
        ),
      );
    },

    clearPendingPermissions(chatId) {
      const row = get().chats[chatId];
      if (!row || row.pendingPermissions.length === 0) return;
      set({ chats: { ...get().chats, [chatId]: { ...row, pendingPermissions: [] } } });
    },
  };
}
