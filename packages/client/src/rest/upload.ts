import type { AttachmentRef } from '@patch/wire';
import type { UploadFile } from '../platform.js';
import { request } from './request.js';

/** Whole-request ceiling for one attachment upload (body transfer + host store). The server's own host wait is 30s. */
const ATTACHMENT_UPLOAD_TIMEOUT_MS = 60_000;

/** An uploaded attachment: the wire ref plus the relative URL to render it inline. */
export type UploadedAttachment = AttachmentRef & { url: string };

/** An attachment file: the original, and the downscaled copy the model reads when a downscale happened. */
export interface AttachmentFile extends UploadFile {
  model?: UploadFile;
}

/** POST one attachment to a draft or chat. An unanswered request fails the upload visibly rather than leaving it on "Uploading". */
export async function uploadAttachmentTo(
  path: string,
  file: AttachmentFile,
): Promise<{ ok: true; ref: UploadedAttachment }> {
  const parts = [{ field: 'file', name: file.name, source: file.source }];
  if (file.model) parts.push({ field: 'model', name: file.model.name, source: file.model.source });
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), ATTACHMENT_UPLOAD_TIMEOUT_MS);
  try {
    return await request<{ ok: true; ref: UploadedAttachment }>(path, {
      method: 'POST',
      form: { parts },
      signal: abort.signal,
    }).finally(() => clearTimeout(timer));
  } catch (e) {
    if (abort.signal.aborted) {
      throw new Error(
        `attachment upload timed out after ${ATTACHMENT_UPLOAD_TIMEOUT_MS / 1000}s (${file.name})`,
      );
    }
    throw e;
  }
}
