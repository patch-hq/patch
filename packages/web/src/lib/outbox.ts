// The web half of the outbox (spec/15 § Composer → Attachments, spec/12 § Guaranteed input delivery): a turn is stored
// (localStorage; file bytes in IndexedDB) before Send returns, so it survives a closed tab. This file holds what is
// the page's own: the bytes, their previews and uploads in flight, and the hook check of a turn held across a reload.

import { attachmentFile } from './attachmentFile.js';
import { filesOnChat, type OutboxEntry, type OutboxFile, type OutboxTurn } from '@patch/outbox';
import type { HookRunResult } from '@patch/wire/hooks';
import { errorCopy, type AttachmentRef } from '@patch/wire';
import { outbox, sendTurn, useChatStore, type OutboxPlatform } from '@patch/client';
import { api } from '../api/rest.js';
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
const inFlight = new Map<
  string,
  Pick<OutgoingFile, 'endUpload'> & { ref: Promise<AttachmentRef> }
>();

/** The attach-time upload of `file`, given up when `signal` says the turn no longer wants it. */
function racedUpload(file: OutboxFile, signal: AbortSignal): Promise<AttachmentRef> | undefined {
  const raced = inFlight.get(file.key);
  if (raced?.endUpload) signal.addEventListener('abort', raced.endUpload, { once: true });
  return raced?.ref;
}

/** Thumbnails of files not yet uploaded, by blob key. */
const previews = new Map<string, string>();

export const webOutboxPlatform: OutboxPlatform = {
  // Attach-time uploads still running when Send raced them land on the draft
  // first, so the move to the chat carries every file that has one.
  promote: async (entry, signal) => {
    await Promise.allSettled(entry.files.map((f) => racedUpload(f, signal)));
    const { refs } = await api.promoteNewChatDraftAttachments(entry.draftId!, entry.chatId, signal);
    return Object.fromEntries(refs.map((r) => [r.id, r]));
  },
  upload: async (entry, file, signal, progress) => {
    const raced = racedUpload(file, signal);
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
        {
          ...attachmentFile(bytes, small === bytes ? undefined : small),
          key: file.key,
          forMessage: true,
        },
        signal,
        progress,
      );
      return toRef(ref);
    } catch (err) {
      // An upload raced from the composer has said why it failed already; this one is the outbox's own.
      if (!signal.aborted)
        useUiStore.getState().pushError(errorCopy.failed('upload'), { detail: err as Error });
      throw err;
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
  localAttachments: (entry) =>
    entry.files.map((f) => {
      const url = (f.source && previews.get(f.source)) || f.url;
      return { name: f.name, kind: f.kind, ...(url ? { uri: url } : {}) };
    }),
};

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
  let stored: OutboxFile[];
  try {
    stored = await Promise.all(
      files.map(async (f, i): Promise<OutboxFile> => {
        const source = f.file
          ? `${chatId}/${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`
          : undefined;
        if (f.file && source) {
          await putBlob(source, f.file);
          if (f.previewUrl) previews.set(source, f.previewUrl);
        }
        const key = f.ref?.id ?? f.key ?? `${source ?? f.name}`;
        if (f.refPromise) inFlight.set(key, { ref: f.refPromise, endUpload: f.endUpload });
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
  } catch (err) {
    useUiStore.getState().pushError(errorCopy.failed('send'), { detail: err as Error });
    return null;
  }
  return sendTurn({ chatId, text, files: stored, ...extra });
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

/** Check a turn stored `held` with the hooks and release it, or hold it blocked, with no composer involved. */
export function checkHeld(chatId: string, localId: string): Promise<void> {
  const entry = outbox.turns().find((e) => e.chatId === chatId && e.localId === localId);
  return entry ? recheck(entry, []) : Promise.resolve();
}

/** Start the outbox: every stored turn picks up where the last page left it, its files drawn from their stored bytes. */
export async function resumeOutbox(): Promise<void> {
  await outbox.resume();
  for (const entry of outbox.turns()) {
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
    if (!filesOnChat(entry)) {
      useChatStore.getState().patchLocalMessage(entry.chatId, entry.localId, {
        localAttachments: webOutboxPlatform.localAttachments(entry),
      });
    }
    if (entry.held && !entry.failure) void recheck(entry, files);
  }
}

/** Forget every turn the outbox holds. */
export function resetOutbox(): void {
  for (const e of outbox.turns()) outbox.discard(e.chatId, e.localId);
}
