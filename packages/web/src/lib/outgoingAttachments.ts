import { errorCopy, type AttachmentRef } from '@patch/wire';
import { api } from '../api/rest.js';
import {
  useComposerAttachmentStore,
  waitForAttachmentUpload,
  type DraftAttachment,
} from '../stores/composerAttachmentStore.js';
import { useUiStore } from '../stores/uiStore.js';
import type { OutgoingFile } from './sendQueue.js';

/** A rejection nobody awaits yet must not raise an unhandled-rejection warning; whoever awaits still sees it. */
function silenceUnlessAwaited(p: Promise<unknown>): void {
  p.catch(() => {});
}

function refOf(a: DraftAttachment): AttachmentRef {
  return {
    id: a.key,
    name: a.name,
    mimeType: a.mimeType ?? (a.kind === 'image' ? 'image/*' : 'application/octet-stream'),
    kind: a.kind,
  };
}

function toOutgoingFile(a: DraftAttachment, refPromise?: Promise<AttachmentRef>): OutgoingFile {
  return {
    ...(a.file ? { file: a.file } : {}),
    name: a.name,
    kind: a.kind,
    ...(a.previewUrl ? { previewUrl: a.previewUrl } : a.url ? { previewUrl: a.url } : {}),
    ...(a.status === 'uploaded' ? { ref: refOf(a) } : refPromise ? { refPromise } : {}),
  };
}

function waitForOwnUpload(draftKey: string, a: DraftAttachment): Promise<AttachmentRef> {
  const p = waitForAttachmentUpload(draftKey, a.key).then((settled) => {
    if (settled?.status === 'uploaded') return refOf(settled);
    throw new Error(`attachment upload failed: ${a.name}`);
  });
  silenceUnlessAwaited(p);
  return p;
}

/** The files of `pending` as a send takes them; one still uploading is waited for, not uploaded twice. */
export function outgoingFiles(draftKey: string, pending: DraftAttachment[]): OutgoingFile[] {
  return pending.map((a) =>
    toOutgoingFile(a, a.status === 'uploading' ? waitForOwnUpload(draftKey, a) : undefined),
  );
}

/** A new chat's files, moved from its draft to the chat just created. */
export async function promotedFiles(
  draftKey: string,
  realChatId: string,
  pending: DraftAttachment[],
): Promise<OutgoingFile[]> {
  let promotedById = new Map<string, AttachmentRef>();
  try {
    const { refs } = await api.promoteNewChatDraftAttachments(draftKey, realChatId);
    promotedById = new Map(refs.map((r) => [r.id, r]));
  } catch (err) {
    useUiStore.getState().pushError(errorCopy.failed('upload'), { detail: (err as Error).message });
  }
  return pending.map((a) => {
    const promoted = promotedById.get(a.key);
    if (promoted) return { ...toOutgoingFile(a), ref: promoted };
    if (a.status !== 'uploading') return toOutgoingFile(a);
    const refPromise = waitForAttachmentUpload(draftKey, a.key).then(async (settled) => {
      if (settled?.status !== 'uploaded') throw new Error(`attachment upload failed: ${a.name}`);
      const { refs } = await api.promoteNewChatDraftAttachments(draftKey, realChatId);
      const match = refs.find((r) => r.id === settled.key);
      if (!match) throw new Error(`attachment upload failed: ${a.name}`);
      return match;
    });
    silenceUnlessAwaited(refPromise);
    return toOutgoingFile(a, refPromise);
  });
}

/** `pending` has been sent: take it off the draft, and off the server's listing for an existing chat. */
export function releaseSent(
  draftKey: string,
  chatId: string,
  isNewChat: boolean,
  pending: DraftAttachment[],
): void {
  const removed = useComposerAttachmentStore.getState().detach(
    draftKey,
    pending.map((a) => a.key),
  );
  if (isNewChat) return;
  const ready = removed.filter((a) => a.status === 'uploaded').map((a) => a.key);
  if (ready.length === 0) return;
  api.detachAttachments(chatId, ready).catch((err: Error) => {
    console.error('draft attachment release:', err.message);
  });
}
