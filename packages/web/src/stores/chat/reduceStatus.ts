import { isSettled, mergeRow, stateRowFields } from './rows.js';
import { ensureRow, ledgerAdd } from './draft.js';
import type { Draft, Handlers } from './draft.js';

const handlers: Handlers = {
  'chat.spawned'(d, e) {
    ledgerAdd(d, 'rostered', e.chatId);
    // A chat first seen here may be an archived one a reconnecting host re-announces; its status lands with its `chat.state`.
    const unseen = d.chats[e.chatId] === undefined;
    const row = ensureRow(d, e.chatId, e.folder);
    d.chats[e.chatId] = {
      ...row,
      ...(unseen ? { awaitingState: true } : {}),
      hostId: e.hostId,
      folder: e.folder,
      jobId: e.jobId ?? row.jobId ?? null,
      ...(e.parentChatId !== undefined ? { parentChatId: e.parentChatId } : {}),
      ...(e.parentChatName !== undefined ? { parentChatName: e.parentChatName } : {}),
      model: e.model ?? null,
    };
  },

  'chat.state'(d, e) {
    const id = e.chatId;
    const row = ensureRow(d, id, e.folder);
    // `lastUpdated` is host-owned: an older frame is a replay or a race.
    if (e.lastUpdated < row.lastUpdated) return;
    const state = e.chatStatus?.state ?? row.chatStatus?.state;
    d.chats[id] = mergeRow(row, {
      ...stateRowFields(e),
      ...(e.lastMessageSeq !== undefined
        ? { lastMessageSeq: Math.max(row.lastMessageSeq ?? -1, e.lastMessageSeq) }
        : {}),
      awaitingState: false,
      // A result that never arrived would keep a settled chat's call spinning.
      openCallIds: isSettled(state) ? [] : (row.openCallIds ?? []),
      chatStatus: e.chatStatus ?? row.chatStatus,
      turnRetrying: e.turnRetrying === true,
    });
  },

  'chat.stopped'(d, e) {
    const row = d.chats[e.chatId];
    if (row?.openCallIds?.length) d.chats[e.chatId] = { ...row, openCallIds: [] };
  },

  'chat.queued'(d, e) {
    ensureRow(d, e.chatId);
  },

  'chat.queue_refused'(d, e) {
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
