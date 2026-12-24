import { isSettled, mergeRow, stateRowFields } from './rows.js';
import { ensureRow, ledgerAdd } from './draft.js';
import type { Handlers } from './draft.js';

const handlers: Handlers = {
  'chat.spawned'(d, e) {
    ledgerAdd(d, 'rostered', e.chatId);
    // A chat first seen here may be an archived one a reconnecting host re-announces; its status lands with its `chat.state`.
    const unseen = d.chats[e.chatId] === undefined;
    const row = ensureRow(d, e.chatId, e)!;
    d.chats[e.chatId] = {
      ...row,
      ...(unseen ? { awaitingState: true } : {}),
      hostId: e.hostId,
      folder: e.folder,
      jobId: e.jobId ?? row.jobId ?? null,
      ...(e.parentChatId !== undefined ? { parentChatId: e.parentChatId } : {}),
      ...(e.parentChatName !== undefined ? { parentChatName: e.parentChatName } : {}),
      ...(e.subagentOf !== undefined ? { subagentOf: e.subagentOf } : {}),
      model: e.model !== undefined ? e.model : row.model,
    };
  },

  'chat.state'(d, e) {
    const id = e.chatId;
    const row = ensureRow(d, id, e);
    if (!row) return;
    // `lastUpdated` is host-owned: an older frame is a replay or a race.
    if (e.lastUpdated < row.lastUpdated) return;
    const state = e.chatStatus?.state ?? row.chatStatus?.state;
    const { subagentOf: _wasSubagentOf, ...merged } = mergeRow(row, {
      ...stateRowFields(e),
      ...(e.lastMessageSeq !== undefined
        ? { lastMessageSeq: Math.max(row.lastMessageSeq ?? -1, e.lastMessageSeq) }
        : {}),
      awaitingState: false,
      lastSeq: Math.max(row.lastSeq, e.lastSeq ?? 0),
      ...(e.lastMessagePreview != null && (e.lastSeq ?? 0) >= row.lastSeq
        ? { lastReply: e.lastMessagePreview }
        : {}),
      // A result that never arrived would keep a settled chat's call spinning.
      openCallIds: isSettled(state) ? [] : (row.openCallIds ?? []),
      chatStatus: e.chatStatus ?? row.chatStatus,
    });
    // Every state frame names a subagent's parent; one that does not is a chat that was spun off.
    d.chats[id] = e.subagentOf !== undefined ? { ...merged, subagentOf: e.subagentOf } : merged;
  },

  'chat.stopped'(d, e) {
    const row = d.chats[e.chatId];
    if (row?.openCallIds?.length) d.chats[e.chatId] = { ...row, openCallIds: [] };
  },

  'chat.queue_refused'(d, e) {
    // Run-next on a message that has started or is gone is what the person wanted or moot, and so is removing one that is gone.
    if (e.action === 'promote' || (e.action === 'unqueue' && e.reason === 'unknown')) return;
    d.queueRefusal = {
      chatId: e.chatId,
      localId: e.localId,
      action: e.action,
      reason: e.reason,
      nonce: (d.queueRefusal?.nonce ?? 0) + 1,
    };
  },
};

export const statusHandlers = handlers;
