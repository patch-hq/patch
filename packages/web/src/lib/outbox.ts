// Outgoing turns, from Send to delivery (spec/15 § Composer → Attachments, spec/12
// § Guaranteed input delivery): the app's one `Outbox` (packages/outbox), wired to
// this surface. A turn is stored (localStorage; file bytes in IndexedDB) before
// Send returns, so it survives a closed tab, then uploads, sends and is dropped on
// the host's ack. The transcript's pending / uploading / failed rows are drawn
// from it.

import {
  Outbox,
  phaseOf,
  type OutboxChange,
  type OutboxEntry,
  type OutboxFile,
  type OutboxTurn,
} from '@patch/outbox';
import type { HookRunResult } from '@patch/wire/hooks';
import { errorCopy, isTransientChatError, type AttachmentRef, type WireEvent } from '@patch/wire';
import { api } from '../api/rest.js';
import { getActiveWs } from '../api/ws.js';
import type { ChatEventEntry, LocalAttachment } from '../stores/chat/types.js';
import { useChatStore } from '../stores/chatStore.js';
import { useToolsStore } from '../stores/toolsStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { downscaleImageFile } from './imageResize.js';
import { deleteBlob, getBlob, putBlob } from './outboxBlobs.js';
import type { OutgoingFile } from './outgoingAttachments.js';

const toRef = (r: AttachmentRef): AttachmentRef => ({
  id: r.id,
  name: r.name,
  mimeType: r.mimeType,
  kind: r.kind,
});

/** Uploads still running when Send raced them, by file key — in memory only. */
const inFlight = new Map<string, Promise<AttachmentRef>>();
/** Thumbnails of files not yet uploaded, by blob key. */
const previews = new Map<string, string>();

function liveWs() {
  const ws = getActiveWs();
  if (!ws) throw new Error('no active ws');
  return ws;
}

export const outbox = new Outbox({
  storage: {
    set: (key, value) => window.localStorage.setItem(key, value),
    delete: (key) => window.localStorage.removeItem(key),
    entries: (prefix) =>
      Object.keys(window.localStorage)
        .filter((k) => k.startsWith(prefix))
        .map((k) => [k, window.localStorage.getItem(k)!]),
  },
  corrupt: (key, error) =>
    useUiStore
      .getState()
      .pushError(errorCopy.failed('send'), { detail: `${key} is unreadable: ${error.message}` }),
  // Attach-time uploads still running when Send raced them land on the draft
  // first, so the move to the chat carries every file that has one.
  promote: async (entry) => {
    await Promise.allSettled(entry.files.map((f) => inFlight.get(f.key)));
    const { refs } = await api.promoteNewChatDraftAttachments(entry.draftId!, entry.chatId);
    return Object.fromEntries(refs.map((r) => [r.id, r]));
  },
  upload: async (entry, file) => {
    const raced = inFlight.get(file.key);
    if (raced) {
      // Consumed, so a Retry uploads afresh rather than meeting the same outcome.
      inFlight.delete(file.key);
      return toRef(await raced);
    }
    try {
      const bytes = file.source ? await getBlob(file.source) : undefined;
      if (!bytes) throw new Error(`${file.name} has neither an upload nor its bytes`);
      // The original is stored and shown; the agent gets a copy within its vision limits.
      const small = file.kind === 'image' ? await downscaleImageFile(bytes) : bytes;
      const { ref } = await api.uploadAttachment(
        entry.chatId,
        bytes,
        small === bytes ? undefined : small,
      );
      return toRef(ref);
    } catch (err) {
      // An upload raced from the composer has said why it failed already; this one is the outbox's own.
      useUiStore.getState().pushError(errorCopy.failed('upload'), { detail: err as Error });
      throw err;
    }
  },
  send: (event, entry) => {
    const ws = liveWs();
    ws.send(event as WireEvent);
    if (entry.interrupt) {
      ws.send({ type: 'chat.promote_request', chatId: entry.chatId, localId: entry.localId });
    }
  },
  release: async (entry) => {
    for (const f of entry.files) {
      if (!f.source) continue;
      const url = previews.get(f.source);
      if (url) URL.revokeObjectURL(url);
      previews.delete(f.source);
      inFlight.delete(f.key);
      await deleteBlob(f.source);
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
        localAttachments: undefined,
        attachments: refs,
        deliveryPending: true,
        deliveryFailed: false,
      };
  }
}

const localAttachments = (entry: OutboxEntry): LocalAttachment[] =>
  entry.files.map((f) => {
    const url = (f.source && previews.get(f.source)) || f.url;
    return { name: f.name, kind: f.kind, ...(url ? { url } : {}) };
  });

function echo(entry: OutboxEntry): void {
  const chats = useChatStore.getState();
  const { chatId, localId } = entry;
  if (entry.retryOfSeq !== undefined) {
    // A retry folds into the bubble it re-runs; it has no row of its own.
    chats.beginRetryAttempt(chatId, entry.retryOfSeq);
    return;
  }
  const shown = chats.timelines[chatId]?.some((e) => e.localId === localId);
  if (!shown) {
    const resolved = entry.files.every((f) => f.ref);
    chats.addLocalMessage(
      chatId,
      entry.text,
      localId,
      entry.folder,
      resolved ? entry.files.map((f) => f.ref!) : undefined,
      resolved ? undefined : { localAttachments: localAttachments(entry) },
    );
  }
  chats.patchLocalMessage(chatId, localId, rowPatch(entry));
}

function mirror(change: OutboxChange): void {
  const chats = useChatStore.getState();
  switch (change.type) {
    case 'failed':
      if (change.entry.retryOfSeq !== undefined) {
        chats.cancelRetryAttempt(change.entry.chatId, change.entry.retryOfSeq);
        useUiStore
          .getState()
          .pushError(errorCopy.failed('send'), { detail: change.entry.failure!.message });
        return;
      }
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

export type SendExtras = Partial<Omit<OutboxTurn, 'files' | 'chatId' | 'text'>>;

/**
 * Send `text` (and `files`) into `chatId`. Resolves with the turn's localId once
 * it is stored, or null after saying why it could not be.
 */
export function sendMessage(
  chatId: string,
  text: string,
  files: OutgoingFile[] = [],
  extra: SendExtras = {},
): Promise<string | null> {
  const stored = storing.then(() => store(chatId, text, files, extra));
  storing = stored;
  return stored;
}

/** Turns are stored one at a time, so a text sent after a file turn still queues behind it. */
let storing: Promise<unknown> = Promise.resolve();

async function store(
  chatId: string,
  text: string,
  files: OutgoingFile[],
  extra: SendExtras,
): Promise<string | null> {
  try {
    const stored = await Promise.all(
      files.map(async (f, i): Promise<OutboxFile> => {
        const source = f.file
          ? `${chatId}/${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`
          : undefined;
        if (f.file && source) {
          await putBlob(source, f.file);
          if (f.previewUrl) previews.set(source, f.previewUrl);
        }
        const key = f.ref?.id ?? `${source ?? f.name}`;
        if (f.refPromise) inFlight.set(key, f.refPromise);
        return {
          key,
          name: f.name,
          mimeType: f.ref?.mimeType ?? f.file?.type ?? 'application/octet-stream',
          kind: f.kind,
          ...(source ? { source } : {}),
          ...(f.ref ? { ref: f.ref } : {}),
          ...(!f.file && f.previewUrl ? { url: f.previewUrl } : {}),
        };
      }),
    );
    return await outbox.enqueue({
      chatId,
      text,
      files: stored,
      disabledTools: useToolsStore.getState().disabledFor(chatId),
      ...extra,
    });
  } catch (err) {
    useUiStore.getState().pushError(errorCopy.failed('send'), { detail: err as Error });
    return null;
  }
}

/** The hooks' advice on a turn, drawn on its row. */
export function noteAdvice(chatId: string, localId: string, results: HookRunResult[]): void {
  const advise = results.filter((r) => r.status !== 'ok' || r.decision === 'advise');
  if (advise.length === 0) return;
  useChatStore.getState().patchLocalMessage(chatId, localId, {
    hookAdvise: advise.map((r) => ({
      hookId: r.hookId,
      hookName: r.hookName,
      ...(r.status !== 'ok'
        ? { analysis: `Hook failed: ${r.error ?? r.status}` }
        : r.analysis !== undefined
          ? { analysis: r.analysis }
          : {}),
    })),
  });
}

/**
 * A turn held when the page closed has lost its verdict, so it is checked
 * again; a blocked one stays in the transcript, files and all, until the user
 * sends it anyway or discards it.
 */
async function recheck(entry: OutboxEntry, files: OutgoingFile[]): Promise<void> {
  const { chatId, localId } = entry;
  const check = await api.checkHooks(chatId, entry.text, files);
  if (!outbox.get(chatId, localId)) return;
  if (check.decision === 'block') {
    const analysis =
      check.results.find((r) => r.decision === 'block')?.analysis ?? 'A hook blocked it';
    outbox.block(chatId, localId, analysis);
    useUiStore.getState().pushError(errorCopy.title('messageBlocked'), { detail: analysis });
    return;
  }
  noteAdvice(chatId, localId, check.results);
  outbox.release(chatId, localId);
}

/** Start the outbox: every stored turn picks up where the last page left it, its files drawn from their stored bytes. */
export async function resumeOutbox(): Promise<void> {
  await outbox.resume();
  for (const entry of outbox.list()) {
    const files: OutgoingFile[] = [];
    for (const f of entry.files) {
      const bytes = f.source ? await getBlob(f.source) : undefined;
      if (f.source && bytes && !previews.has(f.source)) {
        previews.set(f.source, URL.createObjectURL(bytes));
      }
      files.push({
        name: f.name,
        kind: f.kind,
        ...(bytes ? { file: bytes } : {}),
        ...(f.ref ? { ref: f.ref } : {}),
      });
    }
    if (entry.files.some((f) => f.source && !f.ref)) {
      useChatStore.getState().patchLocalMessage(entry.chatId, entry.localId, {
        localAttachments: localAttachments(entry),
      });
    }
    if (entry.held && !entry.failure) void recheck(entry, files);
  }
}

/** Forget every turn the outbox holds. */
export function resetOutbox(): void {
  for (const e of outbox.list()) outbox.discard(e.chatId, e.localId);
}
