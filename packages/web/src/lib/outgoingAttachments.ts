import type { AttachmentRef } from '@patch/wire';
import { api } from '../api/rest.js';
import {
  endAttachmentUpload,
  useComposerAttachmentStore,
  waitForAttachmentUpload,
  type DraftAttachment,
} from '../stores/composerAttachmentStore.js';

/**
 * A file a turn is sent with. `ref` is set once it is uploaded already; `refPromise`
 * stands for an attach-time upload still running when Send was pressed, and `endUpload` gives it up. `file` is
 * the local copy — absent when another surface attached it.
 */
export interface OutgoingFile {
  file?: File;
  /** The key its attach-time upload went under, so sending it again is not another file. */
  key?: string;
  name: string;
  kind: 'image' | 'file';
  /** Object URL of the local copy (images) — drawn in the stream while it uploads. */
  previewUrl?: string;
  ref?: AttachmentRef;
  refPromise?: Promise<AttachmentRef>;
  endUpload?: () => void;
}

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

function toOutgoingFile(draftKey: string, a: DraftAttachment): OutgoingFile {
  return {
    ...(a.file ? { file: a.file } : {}),
    key: a.key,
    name: a.name,
    kind: a.kind,
    ...(a.previewUrl ? { previewUrl: a.previewUrl } : a.url ? { previewUrl: a.url } : {}),
    ...(a.status === 'uploaded' ? { ref: refOf(a) } : {}),
    ...(a.status === 'uploading'
      ? {
          refPromise: waitForOwnUpload(draftKey, a),
          endUpload: () => endAttachmentUpload(draftKey, a.key),
        }
      : {}),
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
  return pending.map((a) => toOutgoingFile(draftKey, a));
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
