// The phone's outbox (spec/12 § Guaranteed input delivery; spec/15 § Composer →
// Attachments): every turn is stored, uploaded, sent in order and removed when
// the host acks it. This file is the phone's half: storage, transport, and the
// echo rows the transcript draws from the outbox's entries.

import {
  Outbox,
  phaseOf,
  type OutboxEntry,
  type OutboxFile,
  type OutboxChange,
  type OutboxTurn,
} from '@patch/outbox';
import { errorCopy, isTransientChatError, type AttachmentRef, type WireEvent } from '@patch/wire';
import { api } from '../api/rest';
import { getWs } from '../api/ws';
import { apiUrl } from '../config';
import { useChatStore, type ChatEventEntry } from '../stores/chatStore';
import { takeAttachmentUpload, waitForAttachmentUpload } from '../stores/composerAttachmentStore';
import { useToolsStore } from '../stores/toolsStore';
import { useUiStore } from '../stores/uiStore';
import { store } from './credential';
import { downscaleImage } from './imageResize';

const toRef = (r: AttachmentRef): AttachmentRef => ({
  id: r.id,
  name: r.name,
  mimeType: r.mimeType,
  kind: r.kind,
});

export const outbox = new Outbox({
  storage: {
    set: (key, value) => store().set(key, value),
    delete: (key) => {
      store().remove(key);
    },
    entries: (prefix) =>
      store()
        .getAllKeys()
        .filter((k) => k.startsWith(prefix))
        .map((k) => [k, store().getString(k)!]),
  },
  corrupt: (key, error) =>
    useUiStore
      .getState()
      .pushError(errorCopy.failed('send'), { detail: `${key} is unreadable: ${error.message}` }),
  // Attach-time uploads still running when Send raced them land on the draft
  // first, so the move to the chat carries every file that has one.
  promote: async (entry) => {
    await Promise.all(entry.files.map((f) => waitForAttachmentUpload(entry.draftId!, f.key)));
    const { refs } = await api.promoteNewChatDraftAttachments(entry.draftId!, entry.chatId);
    return Object.fromEntries(refs.map((r) => [r.id, r]));
  },
  // Take what the attach-time upload made rather than uploading the file twice.
  upload: async (entry, file) => {
    const settled = await takeAttachmentUpload(entry.draftId ?? entry.chatId, file.key);
    if (settled?.status === 'uploaded') return toRef({ ...settled, id: settled.key });
    if (settled?.status === 'failed') throw new Error(`${file.name} did not upload`);
    try {
      if (!file.source) throw new Error(`${file.name} has neither an upload nor its bytes`);
      const local = { uri: file.source, name: file.name, mimeType: file.mimeType };
      const up =
        file.kind === 'image'
          ? await downscaleImage({ ...local, width: file.width, height: file.height })
          : local;
      return toRef((await api.uploadAttachment(entry.chatId, up)).ref);
    } catch (err) {
      useUiStore.getState().pushError(errorCopy.failed('upload'), { detail: err as Error });
      throw err;
    }
  },
  send: (event, entry) => {
    const ws = getWs();
    ws.send(event);
    if (entry.interrupt) {
      ws.send({ type: 'chat.promote_request', chatId: entry.chatId, localId: entry.localId });
    }
  },
});

/** The transcript row an entry is drawn as, from what the outbox holds. */
function rowPatch(entry: OutboxEntry): Partial<ChatEventEntry> {
  const refs = entry.files.flatMap((f) => (f.ref ? [f.ref] : []));
  const upload = { done: refs.length, total: entry.files.length };
  switch (phaseOf(entry)) {
    case 'failed':
      return entry.failure!.stage === 'upload'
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
        attachments: refs,
        held: phaseOf(entry) === 'held',
        deliveryPending: true,
        deliveryFailed: false,
      };
  }
}

function echo(entry: OutboxEntry): void {
  const chats = useChatStore.getState();
  const shown = chats.timelines[entry.chatId]?.some((e) => e.localId === entry.localId);
  if (!shown) {
    const resolved = entry.files.every((f) => f.ref);
    chats.appendLocalUserMessage(
      entry.chatId,
      entry.text,
      entry.localId,
      resolved ? entry.files.map((f) => f.ref!) : undefined,
      resolved
        ? undefined
        : {
            localAttachments: entry.files.map((f) => ({
              uri: f.source ?? (f.url ? apiUrl(f.url) : ''),
              name: f.name,
              mimeType: f.mimeType,
              kind: f.kind,
            })),
          },
    );
  }
  chats.patchLocalMessage(entry.chatId, entry.localId, rowPatch(entry));
}

function mirror(change: OutboxChange): void {
  const chats = useChatStore.getState();
  switch (change.type) {
    case 'failed':
      echo(change.entry);
      return;
    case 'upsert':
      echo(change.entry);
      return;
    case 'remove':
      if (change.delivered) chats.clearDelivery(change.chatId, change.localId);
      else chats.removeLocalMessage(change.chatId, change.localId);
  }
}
outbox.subscribe(mirror);

/** Every input that is taken is acked by its localId (the host, or the server's queue when it holds it). */
export function observeDelivery(event: WireEvent): void {
  if (event.type === 'chat.input_ack' || event.type === 'chat.queued') {
    outbox.ack(event.chatId, event.localId);
  } else if (event.type === 'chat.error' && !isTransientChatError(event.error.code)) {
    outbox.refused(event.chatId);
  }
}

/**
 * Send `text` (and `files`) into `chatId`. Resolves with the turn's localId once
 * it is stored, or null after saying why it could not be.
 */
export async function sendMessage(
  chatId: string,
  text: string,
  files: OutboxFile[] = [],
  extra: Partial<OutboxTurn> = {},
): Promise<string | null> {
  try {
    return await outbox.enqueue({
      chatId,
      text,
      files,
      disabledTools: useToolsStore.getState().disabledFor(chatId),
      ...extra,
    });
  } catch (err) {
    useUiStore.getState().pushError(errorCopy.failed('send'), { detail: err as Error });
    return null;
  }
}
