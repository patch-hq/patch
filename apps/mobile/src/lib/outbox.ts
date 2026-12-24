// The phone's half of the outbox (spec/12 § Guaranteed input delivery; spec/15 § Composer → Attachments): where a
// file's bytes come from, how it is uploaded and how an unfinished one is drawn. Storage, ordering, delivery and
// the echo rows are the shared outbox's.

import { attachmentFile } from './attachmentFile';
import { errorCopy, type AttachmentRef } from '@patch/wire';
import { configureDelivery, sendTurn, type OutboxPlatform } from '@patch/client';
import type { OutboxEntry, OutboxFile, OutboxTurn } from '@patch/outbox';
import { api } from '../api/rest';
import { getWs } from '../api/ws';
import {
  endAttachmentUpload,
  takeAttachmentUpload,
  waitForAttachmentUpload,
} from '../stores/composerAttachmentStore';
import { useUiStore } from '../stores/uiStore';
import { downscaleImage } from './imageResize';

const toRef = (r: AttachmentRef): AttachmentRef => ({
  id: r.id,
  name: r.name,
  mimeType: r.mimeType,
  kind: r.kind,
});

/** When `signal` says the turn no longer wants its files, their attach-time uploads are given up too. */
function endUploadsWith(signal: AbortSignal, entry: OutboxEntry, files: OutboxFile[]): void {
  const draftKey = entry.draftId ?? entry.chatId;
  signal.addEventListener(
    'abort',
    () => {
      for (const f of files) endAttachmentUpload(draftKey, f.key);
    },
    { once: true },
  );
}

export const phoneOutboxPlatform: OutboxPlatform = {
  // Attach-time uploads still running when Send raced them land on the draft
  // first, so the move to the chat carries every file that has one.
  promote: async (entry, signal) => {
    endUploadsWith(signal, entry, entry.files);
    await Promise.all(entry.files.map((f) => waitForAttachmentUpload(entry.draftId!, f.key)));
    const { refs } = await api.promoteNewChatDraftAttachments(entry.draftId!, entry.chatId, signal);
    return Object.fromEntries(refs.map((r) => [r.id, r]));
  },
  // Take what the attach-time upload made rather than uploading the file twice.
  upload: async (entry, file, signal, progress) => {
    endUploadsWith(signal, entry, [file]);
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
      const sent = { ...attachmentFile(up), key: file.key, forMessage: true };
      return toRef((await api.uploadAttachment(entry.chatId, sent, signal, progress)).ref);
    } catch (err) {
      if (!signal.aborted)
        useUiStore.getState().pushError(errorCopy.failed('upload'), { detail: err as Error });
      throw err;
    }
  },
  localAttachments: (entry) =>
    entry.files.map((f) => ({
      uri: f.source ?? f.url ?? '',
      name: f.name,
      mimeType: f.mimeType,
      kind: f.kind,
    })),
};

configureDelivery({ send: (event) => getWs().send(event), outbox: phoneOutboxPlatform });

/** Send `text` (and `files`) into `chatId`. Resolves with the turn's localId once it is stored, or null after saying why it could not be. */
export function sendMessage(
  chatId: string,
  text: string,
  files: OutboxFile[] = [],
  extra: Partial<OutboxTurn> = {},
): Promise<string | null> {
  return sendTurn({ chatId, text, files, ...extra });
}
