import { isHostAway, isTransientChatError } from '@patch/wire';
import { isSettled, mergeRow, stateRowFields } from './rows.js';
import { addTurnEnd, ensureRow, lastIndexWhere, ledgerAdd, ownTimeline } from './draft.js';
import type { Draft, Handlers } from './draft.js';
import type { ChatEventEntry } from './types.js';

/**
 * The host speaking again resolves the link-lost notice (spec/04 § Activity):
 * drop transient error cards, and `sdk_error` ones once the retry runs. The
 * last one dropped is filed on the failed turn's attempt so the pager keeps it.
 */
function clearTransientErrors(d: Draft, chatId: string, retried: boolean): void {
  const removable = (e: ChatEventEntry): boolean =>
    e.kind === 'error' &&
    (isTransientChatError(e.errorCode) || (retried && e.errorCode === 'sdk_error'));
  if (!d.timelines[chatId]?.some(removable)) return;
  const list = ownTimeline(d, chatId);
  let last: ChatEventEntry | undefined;
  for (let i = list.length - 1; i >= 0; i--) {
    if (!removable(list[i]!)) continue;
    last ??= list[i];
    list.splice(i, 1);
  }
  // A type-ahead message below the transcript never ran, so it is not what failed.
  const at = lastIndexWhere(list, (e) => e.kind === 'message' && e.role === 'user' && !e.queued);
  if (!last || at < 0) return;
  const turn = list[at]!;
  const prior = turn.attempts ?? [{ seq: turn.seq }];
  const tail = prior[prior.length - 1]!;
  // An attempt has one outcome; the first recorded is the real one.
  if (tail.error !== undefined) return;
  list[at] = {
    ...turn,
    attempts: [
      ...prior.slice(0, -1),
      {
        ...tail,
        error: last.content,
        ...(last.errorCode !== undefined ? { errorCode: last.errorCode } : {}),
      },
    ],
  };
}

/** `running` again: a turn marked failed is back in flight, and its failure becomes its own row. */
function resumeFailedTurn(d: Draft, chatId: string): void {
  const list = d.timelines[chatId];
  const at = list
    ? lastIndexWhere(list, (e) => e.kind === 'message' && e.role === 'user' && !e.queued)
    : -1;
  const failed = list?.[at];
  if (!failed?.turnFailed) return;
  const own = ownTimeline(d, chatId);
  own[at] = { ...failed, turnFailed: false, turnErrorMessage: undefined, turnFailedSeq: undefined };
  if (failed.turnFailedSeq !== undefined && failed.turnErrorMessage !== undefined) {
    own.push({
      seq: failed.turnFailedSeq,
      kind: 'error',
      errorCode: 'sdk_error',
      content: failed.turnErrorMessage,
      at: d.now,
    });
  }
}

/** An idle chat holds nothing behind a turn; `chat.dequeued` is live-only, so a missed one would leave a message queued. */
function unqueueAll(d: Draft, chatId: string): void {
  if (!d.timelines[chatId]?.some((e) => e.queued)) return;
  const list = ownTimeline(d, chatId);
  list.forEach((e, i) => {
    if (e.queued) list[i] = { ...e, queued: false };
  });
}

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
    const end = e.chatStatus?.lastEnd;
    if (end) addTurnEnd(d, id, end.turnId, end);
    if (!isHostAway(e.chatStatus ?? row.chatStatus)) {
      clearTransientErrors(d, id, row.turnRetrying === true);
    }
    if (state === 'running') resumeFailedTurn(d, id);
    if (state === 'idle') unqueueAll(d, id);
  },

  'chat.stopped'(d, e) {
    const row = d.chats[e.chatId];
    if (row?.openCallIds?.length) d.chats[e.chatId] = { ...row, openCallIds: [] };
    // The reply stopped mid-stream: settle it so the caret goes away.
    const list = d.timelines[e.chatId];
    const at = list
      ? lastIndexWhere(list, (x) => x.kind === 'message' && x.role === 'assistant' && !!x.streaming)
      : -1;
    if (list && at >= 0) ownTimeline(d, e.chatId)[at] = { ...list[at]!, streaming: false };
    if (e.turnId !== undefined && e.cause !== undefined) {
      addTurnEnd(d, e.chatId, e.turnId, {
        cause: e.cause,
        ...(e.stoppedBy !== undefined ? { stoppedBy: e.stoppedBy } : {}),
      });
    }
  },

  'chat.queued'(d, e) {
    ensureRow(d, e.chatId);
    const list = ownTimeline(d, e.chatId);
    const at = list.findIndex((x) => x.kind === 'message' && x.localId === e.localId);
    const flags = {
      ...(e.ownTurn ? { queuedOwnTurn: true } : {}),
      ...(e.delivery ? { delivery: e.delivery } : {}),
    };
    if (at >= 0 && list[at]!.queued) {
      // The host re-announcing an edit: the turn keeps its place in the queue.
      list[at] = { ...list[at]!, content: e.message, ...flags };
    } else if (at >= 0) {
      // A positive delivery signal: the turn moves below the live transcript.
      const [turn] = list.splice(at, 1);
      list.push({
        ...turn!,
        queued: true,
        ...flags,
        deliveryPending: false,
        deliveryFailed: false,
      });
    } else if (!d.ledger.settled.has(`${e.chatId}::${e.localId}`)) {
      // From another surface (a settled turn's late announcement is ignored). Local timestamp seqs sort after stream seqs.
      list.push({
        seq: d.now,
        kind: 'message',
        role: 'user',
        content: e.message,
        localId: e.localId,
        queued: true,
        ...flags,
        at: d.now,
      });
    }
  },

  'chat.dequeued'(d, e) {
    const at =
      d.timelines[e.chatId]?.findIndex((x) => x.kind === 'message' && x.localId === e.localId) ??
      -1;
    if (at < 0) return;
    const list = ownTimeline(d, e.chatId);
    if (e.reason === 'cancelled') list.splice(at, 1);
    else list[at] = { ...list[at]!, queued: false };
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
