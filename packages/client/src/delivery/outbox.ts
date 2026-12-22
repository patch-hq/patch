// Outgoing turns, from Send to delivery (spec/12 § Guaranteed input delivery; spec/15 § Composer → Attachments): the
// one `Outbox` (packages/outbox), wired to a surface through the adapter. A turn is stored before Send returns, then
// uploads, sends in order and is dropped on the host's ack. The transcript's pending, uploading and failed rows are
// drawn from it.

import {
  Outbox,
  filesOnChat,
  phaseOf,
  Refused,
  TryLater,
  type OutboxChange,
  type OutboxEntry,
  type OutboxTurn,
} from '@patch/outbox';
import { ApiError } from '../rest/request.js';
import { changeKinds, type ChangeName } from '../changes/kinds.js';
import { changeLanded } from '../changes/landed.js';
import { errorCopy, isTransientChatError, type WireEvent } from '@patch/wire';
import { useChatStore } from '../chat/store.js';
import type { ChatEventEntry } from '../chat/types.js';
import { deliveryPlatform, platform } from '../platform.js';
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
const goneOnNotFound = (entry: { name: string }): boolean =>
  entry.name.startsWith('chat.') && entry.name !== 'chat.spawn';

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
  promote: (entry) => deliveryPlatform().outbox.promote(entry),
  upload: (entry, file) =>
    deliveryPlatform()
      .outbox.upload(entry, file)
      .catch((e: unknown) => {
        throw asOutboxFailure(e, 'host', false);
      }),
  send: (event, entry) => {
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
      | { send(body: unknown, signal: AbortSignal): Promise<unknown> }
      | undefined;
    if (!kind) throw new Error(`unknown change ${entry.name}`);
    try {
      const answer = await kind.send(entry.body, signal);
      changeLanded.emit({ name: entry.name, body: entry.body, answer, gone: false });
    } catch (e) {
      if (e instanceof ApiError && e.status === 404 && goneOnNotFound(entry)) {
        useChatStore.getState().removeChat(entry.lane);
        changeLanded.emit({ name: entry.name, body: entry.body, answer: null, gone: true });
        return;
      }
      throw asOutboxFailure(e, entry.name === 'chat.spawn' ? 'spawn' : 'host');
    }
  },
  release: (entry) => deliveryPlatform().outbox.release?.(entry),
});

/** The transcript row an entry is drawn as, from what the outbox holds. */
function rowPatch(entry: OutboxEntry): Partial<ChatEventEntry> {
  const refs = entry.files.flatMap((f) => (f.ref ? [f.ref] : []));
  const upload = { done: refs.length, total: entry.files.length };
  switch (phaseOf(entry)) {
    case 'notSent':
      return entry.failure?.stage === 'upload'
        ? { upload: { ...upload, failed: true }, deliveryPending: false }
        : { upload: undefined, deliveryPending: false, deliveryFailed: true };
    case 'uploading':
      return {
        upload: { ...upload, failed: false },
        deliveryPending: false,
        deliveryFailed: false,
      };
    default:
      return {
        upload: undefined,
        localAttachments: undefined,
        attachments: refs,
        held: phaseOf(entry) === 'held',
        deliveryPending: true,
        deliveryFailed: false,
      };
  }
}

/** Draw the entry's row, adding it when the transcript does not hold it yet. */
export function echo(entry: OutboxEntry): void {
  const chats = useChatStore.getState();
  const { chatId, localId } = entry;
  if (entry.retryOfSeq !== undefined) {
    // A retry folds into the bubble it re-runs; it has no row of its own.
    chats.beginRetryAttempt(chatId, entry.retryOfSeq);
    return;
  }
  const shown = chats.timelines[chatId]?.some((e) => e.localId === localId);
  if (!shown) {
    const resolved = filesOnChat(entry);
    chats.addLocalMessage(
      chatId,
      entry.text,
      localId,
      entry.folder,
      resolved ? entry.files.map((f) => f.ref!) : undefined,
      resolved
        ? undefined
        : { localAttachments: deliveryPlatform().outbox.localAttachments(entry) },
    );
  }
  chats.patchLocalMessage(chatId, localId, rowPatch(entry));
}

function mirror(change: OutboxChange): void {
  const chats = useChatStore.getState();
  if (change.type === 'remove') {
    if (change.delivered) chats.clearDelivery(change.lane, change.localId);
    else chats.removeLocalMessage(change.lane, change.localId);
    return;
  }
  const { entry } = change;
  if (entry.kind !== 'turn') return;
  if (change.type === 'failed' && entry.retryOfSeq !== undefined) {
    chats.cancelRetryAttempt(entry.chatId, entry.retryOfSeq);
    platform().toast.error(errorCopy.failed('send'), { detail: entry.failure!.message });
    return;
  }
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

/** Every input that is taken is acked by its localId (the host, or the server's queue when it holds it). */
export function observeDelivery(event: WireEvent): void {
  if (event.type === 'chat.input_ack' || event.type === 'chat.queued') {
    outbox.ack(event.chatId, event.localId);
  } else if (event.type === 'chat.error' && !isTransientChatError(event.error.code)) {
    outbox.refused(event.chatId);
  }
}

/** Store `turn` in the outbox. Resolves with its localId, or null after saying why it could not be stored. */
export async function sendTurn(
  turn: Omit<OutboxTurn, 'disabledTools'> & Partial<Pick<OutboxTurn, 'disabledTools'>>,
): Promise<string | null> {
  try {
    return await outbox.enqueue({
      disabledTools: useToolsStore.getState().disabledFor(turn.chatId),
      ...turn,
    });
  } catch (err) {
    platform().toast.error(errorCopy.failed('send'), { detail: err as Error });
    return null;
  }
}
