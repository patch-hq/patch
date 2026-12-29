// Outgoing turns, from Send to delivery (spec/12 § Guaranteed input delivery; spec/15 § Composer → Attachments): the
// one `Outbox` (packages/outbox), wired to a surface through the adapter. A turn is stored before Send returns, then
// uploads, sends in order and is dropped on the host's ack. The transcript's pending, uploading and failed rows are
// drawn from it.

import { uploadProgress } from './uploadProgress.js';
import {
  Outbox,
  filesOnChat,
  Refused,
  TryLater,
  type OutboxChange,
  type OutboxEntry,
  type OutboxTurn,
  phaseOf,
} from '@patch/outbox';
import { ApiError } from '../rest/request.js';
import { changeKinds, type ChangeName } from '../changes/kinds.js';
import { changeLanded } from '../changes/landed.js';
import {
  DECISION_ANSWERS_PROTOCOL,
  errorCopy,
  isTransientChatError,
  type AttachmentRef,
  type WireEvent,
} from '@patch/wire';
import { sendRefused, storageWorked } from '../lib/storageRefused.js';
import { useChatStore } from '../chat/store.js';
import { answerWords } from '../decisions/answerWords.js';
import { deliveryPlatform, platform } from '../platform.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { useToolsStore } from '../stores/toolsStore.js';

/** Codes the server uses for "not now": the host or link is away or restarting, so the change is held, not refused. */
export const TRY_LATER_CODES: readonly string[] = [
  'daemon_unavailable',
  'daemon_timeout',
  'host_offline',
  'host_timeout',
  'host_restarting',
  'device_offline',
  'device_timeout',
];

/**
 * The one rule for what a failed change says. A "not now" is held (`TryLater`); a refusal is the plain
 * sentence from `errorCopy`, with the server's own code and message kept apart as its detail. The server's
 * text is never the reason.
 */
export function asOutboxFailure(e: unknown, site: 'spawn' | 'host', canHold = true): Error {
  if (canHold && e instanceof ApiError && TRY_LATER_CODES.includes(e.code))
    return new TryLater(e.code);
  const human =
    e instanceof ApiError
      ? errorCopy.fromCode({ code: e.code, message: e.detail ?? undefined }, site)
      : errorCopy.fromCode({ message: (e as Error).message }, site);
  return new Refused(human.title.text, human.detail);
}

/** A chat the server has never heard of or no longer holds: the change has nothing left to apply to. */
const chatGone = (entry: { name: string }): boolean =>
  entry.name.startsWith('chat.') && entry.name !== 'chat.spawn';

/** Something whose removal was asked for is already not there. */
const alreadyDeleted = (entry: { name: string }): boolean =>
  (changeKinds[entry.name as ChangeName] as { deletes?: true } | undefined)?.deletes === true;

export const outbox = new Outbox({
  storage: {
    set: (key, value) => platform().storage.set(key, value),
    delete: (key) => platform().storage.remove(key),
    entries: (prefix) =>
      platform()
        .storage.keys(prefix)
        .map((k) => [k, platform().storage.getString(k)!]),
  },
  corrupt: (key, error) =>
    platform().toast.error(errorCopy.failed('send'), {
      detail: `${key} is unreadable: ${error.message}`,
    }),
  promote: (entry, signal) => deliveryPlatform().outbox.promote(entry, signal),
  upload: (entry, file, signal) =>
    deliveryPlatform()
      .outbox.upload(entry, file, signal, (fraction) =>
        uploadProgress.set(entry.localId, file.key, fraction),
      )
      .catch((e: unknown) => {
        throw asOutboxFailure(e, 'host', false);
      })
      .finally(() => uploadProgress.clear(entry.localId, file.key)),
  send: (event, entry) => {
    // Checked as it leaves, however it was sent (a resend and a reconnect too): an older server would pass the words on
    // as a plain message and leave the card open.
    const server = usePresenceStore.getState().serverProtocol;
    if (entry.answers && server !== null && server < DECISION_ANSWERS_PROTOCOL) {
      const reason = 'Patch server needs updating';
      outbox.refuse(entry.chatId, entry.localId, reason, 'It is too old to take this answer.');
      throw new Error(reason);
    }
    deliveryPlatform().send(event as WireEvent);
    if (entry.interrupt) {
      deliveryPlatform().send({
        type: 'chat.promote_request',
        chatId: entry.chatId,
        localId: entry.localId,
      });
    }
  },
  sendChange: async (entry, signal) => {
    const kind = changeKinds[entry.name as ChangeName] as
      | { send(body: unknown, signal: AbortSignal, id: string): Promise<unknown> }
      | undefined;
    if (!kind) throw new Error(`unknown change ${entry.name}`);
    try {
      const answer = await kind.send(entry.body, signal, entry.localId);
      changeLanded.emit({ name: entry.name, body: entry.body, answer, gone: false });
    } catch (e) {
      // The server's own not-found code, never a bare 404: a proxy answers those, and must not drop a chat.
      if (e instanceof ApiError && e.isNotFound) {
        if (chatGone(entry)) {
          useChatStore.getState().removeChat(entry.lane);
          changeLanded.emit({ name: entry.name, body: entry.body, answer: null, gone: true });
          return;
        }
        if (alreadyDeleted(entry)) return;
      }
      throw e instanceof TryLater
        ? e
        : asOutboxFailure(e, entry.name === 'chat.spawn' ? 'spawn' : 'host');
    }
  },
  release: (entry) => deliveryPlatform().outbox.release?.(entry),
});

/** Draw the entry's bubble, adding it when the transcript does not hold it yet; where it stands is `useDeliveryState`'s to say. */
export function echo(entry: OutboxEntry): void {
  const chats = useChatStore.getState();
  const { chatId, localId } = entry;
  if (entry.retryOfSeq !== undefined) {
    // A retry folds into the bubble it re-runs; it has no row of its own.
    chats.beginRetryAttempt(chatId, entry.retryOfSeq, localId);
    return;
  }
  const shown = chats.timelines[chatId]?.find((e) => e.localId === localId);
  const resolved = filesOnChat(entry);
  if (!shown) {
    chats.addLocalMessage(
      chatId,
      entry.text,
      localId,
      resolved ? entry.files.map((f) => f.ref!) : undefined,
      {
        ...(resolved
          ? {}
          : { localAttachments: deliveryPlatform().outbox.localAttachments(entry) }),
        ...(entry.answers ? { answers: entry.answers } : {}),
        ...(entry.restricted ? { restricted: true as const } : {}),
      },
    );
  } else if (resolved && shown.localAttachments) {
    chats.patchLocalMessage(chatId, localId, {
      attachments: entry.files.map((f) => f.ref!),
      localAttachments: undefined,
    });
  }
}

function mirror(change: OutboxChange): void {
  const chats = useChatStore.getState();
  if (change.type === 'remove') {
    if (!change.delivered) {
      chats.removeLocalMessage(change.lane, change.localId);
      chats.cancelRetryAttempt(change.lane, change.localId);
    }
    return;
  }
  const { entry } = change;
  if (entry.kind !== 'turn') return;
  echo(entry);
}
outbox.subscribe(mirror);

/** A chat the server lists is one it has, whatever came of the request that made it: its new-chat change is done. */
function settleSpawnsOfListedChats(): void {
  const { rostered } = useChatStore.getState().ledger;
  for (const e of outbox.list()) {
    if (e.kind === 'change' && e.name === 'chat.spawn' && rostered.has(e.lane)) {
      outbox.ack(e.lane, e.localId);
    }
  }
}
outbox.subscribe((change) => {
  if (change.type !== 'remove') settleSpawnsOfListedChats();
});
useChatStore.subscribe((state, prev) => {
  if (state.ledger.rostered !== prev.ledger.rostered) settleSpawnsOfListedChats();
});

/**
 * What the server and the host say about a turn, read by its localId alone: an ack or a queued notice is the end of its
 * delivery; a `chat.dequeued` that cancelled it ends a retry's pending attempt; a `chat.error` that names it refuses it (or, for a try-later code, holds it for its host). Any other
 * `chat.error` is the chat's and leaves the outbox alone. Returns `false` for a refusal the outbox has taken and the
 * transcript does not record, so it is drawn once, under the message.
 */
export function observeDelivery(event: WireEvent): void | false {
  if (event.type === 'chat.input_ack' || event.type === 'chat.queued') {
    outbox.ack(event.chatId, event.localId);
    return;
  }
  if (event.type === 'chat.dequeued' && event.reason === 'cancelled') {
    useChatStore.getState().cancelRetryAttempt(event.chatId, event.localId);
    return;
  }
  if (event.type !== 'chat.error' || event.rejectedLocalId === undefined) return;
  const { chatId, rejectedLocalId, error } = event;
  if (isTransientChatError(error.code)) {
    outbox.tryLater(chatId, rejectedLocalId);
    return;
  }
  const human = errorCopy.fromCode({ code: error.code, message: error.message }, 'host');
  const refused = outbox.refuse(chatId, rejectedLocalId, human.title.text, human.detail);
  return refused && event.seq === undefined ? false : undefined;
}

/** Answer `localId` is stored: it takes the place of this chat's earlier answers to the card that did not go, which it would wait behind for ever. */
function replaceNotSent(chatId: string, localId: string, decisionId: string): void {
  for (const e of outbox.turns()) {
    if (e.chatId !== chatId || e.localId === localId || e.answers?.decisionId !== decisionId)
      continue;
    if (phaseOf(e) === 'notSent') outbox.discard(chatId, e.localId);
  }
}

/** Store `turn` in the outbox, under `localId` when it is a retry still pending, which is sent again under its own id. Resolves with its localId, or null after saying why it could not be stored. */
export async function sendTurn(
  turn: Omit<OutboxTurn, 'disabledTools'> & Partial<Pick<OutboxTurn, 'disabledTools'>>,
  localId?: string,
): Promise<string | null> {
  try {
    const edit = useToolsStore.getState().takeEdit(turn.chatId);
    const id = await outbox.enqueue(
      { disabledTools: edit ?? [], ...(edit ? { toolsChanged: true as const } : {}), ...turn },
      localId,
    );
    storageWorked();
    if (turn.answers) replaceNotSent(turn.chatId, id, turn.answers.decisionId);
    return id;
  } catch (err) {
    sendRefused(err);
    return null;
  }
}

const filesOf = (refs: readonly AttachmentRef[] = []) =>
  refs.map((ref) => ({
    key: ref.id,
    name: ref.name,
    mimeType: ref.mimeType,
    kind: ref.kind,
    ref,
  }));

/**
 * Send a message the chat refused after the server took it, as a new message: its id is one the host has not seen, since
 * it would discard the refused one's as a duplicate. An answer whose card is no longer open goes as an ordinary message.
 * The refused message leaves the transcript once the new one is stored.
 */
export async function sendRefusedAgain(chatId: string, localId: string): Promise<void> {
  const { timelines, chats } = useChatStore.getState();
  const refused = timelines[chatId]?.find((e) => e.localId === localId);
  if (!refused?.refused) return;
  const { answers, content = '' } = refused;
  const open = chats[chatId]?.decisions?.some((d) => d.id === answers?.decisionId) === true;
  const sent = await sendTurn({
    chatId,
    files: filesOf(refused.attachments),
    text: answers && !open ? answerWords(answers, content) : content,
    ...(answers && open ? { answers } : {}),
    ...(refused.restricted ? { restricted: true as const } : {}),
  });
  if (sent !== null) useChatStore.getState().removeLocalMessage(chatId, localId);
}

/**
 * Retry a message that was sent: its turn runs again where it is, folded into its bubble (spec/12 § Retry in place).
 * A retry still pending on the bubble holds its own id, which a press sends again (the host takes it once); with none
 * pending a press is a new retry under a new id.
 */
export function retryTurn(
  chatId: string,
  entry: {
    seq: number;
    content?: string | undefined;
    attachments?: readonly AttachmentRef[] | undefined;
    attempts?: readonly { localId?: string | undefined; pending?: true | undefined }[] | undefined;
  },
): Promise<string | null> {
  const last = entry.attempts?.at(-1);
  return sendTurn(
    {
      chatId,
      text: entry.content ?? '',
      files: filesOf(entry.attachments),
      retryOfSeq: entry.seq,
    },
    last?.pending ? last.localId : undefined,
  );
}
