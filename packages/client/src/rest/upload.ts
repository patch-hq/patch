import type { AttachmentRef } from '@patch/wire';
import type { UploadFile } from '../platform.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { isHostOffline, request, type ApiError } from './request.js';

/** Ceiling on one attempt at an attachment upload (body transfer + host store). The server's own host wait is 30s. */
const ATTACHMENT_UPLOAD_TIMEOUT_MS = 60_000;

/** An uploaded attachment: the wire ref plus the relative URL to render it inline. */
export type UploadedAttachment = AttachmentRef & { url: string };

/** An attachment file: the original, and the downscaled copy the model reads when a downscale happened. */
export interface AttachmentFile extends UploadFile {
  model?: UploadFile;
}

/**
 * Runs `send`, which hands files to a chat's host; while that host is offline the files wait for it and go again
 * when it is back (spec/12 § Offline, "Not now is not a refusal"). `signal` ends the wait; a caller without one is
 * told at once that the host is offline.
 */
export async function holdForHost<T>(send: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (;;) {
    try {
      return await send();
    } catch (e) {
      if (!signal || signal.aborted || !isHostOffline(e)) throw e;
      const { hostId } = (e as ApiError).body as { hostId?: string };
      const isOnline = (): boolean =>
        usePresenceStore.getState().hosts[hostId ?? '']?.online === true;
      if (hostId === undefined || isOnline()) throw e;
      await new Promise<void>((resolve, reject) => {
        const stop = usePresenceStore.subscribe(() => {
          if (!isOnline()) return;
          stop();
          signal.removeEventListener('abort', onAbort);
          resolve();
        });
        const onAbort = (): void => {
          stop();
          reject(signal.reason);
        };
        signal.addEventListener('abort', onAbort, { once: true });
      });
    }
  }
}

/** POST one attachment to a draft or chat. `signal` ends a wait for the link or the host, never an upload under way. */
export function uploadAttachmentTo(
  path: string,
  file: AttachmentFile,
  signal?: AbortSignal,
): Promise<{ ok: true; ref: UploadedAttachment }> {
  const parts = [{ field: 'file', name: file.name, source: file.source }];
  if (file.model) parts.push({ field: 'model', name: file.model.name, source: file.model.source });
  return holdForHost(
    () =>
      request(path, {
        method: 'POST',
        form: { parts },
        timeoutMs: ATTACHMENT_UPLOAD_TIMEOUT_MS,
        signal,
      }),
    signal,
  );
}
