import type { AttachmentRef } from '@patch/wire';
import type { UploadFile } from '../platform.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { isHostOffline, request, type ApiError } from './request.js';

/** Ceiling on one attempt at handing files over (body transfer + host store). The server's own host wait is 30s. */
export const HAND_OVER_TIMEOUT_MS = 60_000;

/** An uploaded attachment: the wire ref plus the relative URL to render it inline. */
export type UploadedAttachment = AttachmentRef & { url: string };

/** How much of one file has gone, 0 to 1. */
export type UploadProgress = (fraction: number) => void;

/** An attachment file: the original, and the downscaled copy the model reads when a downscale happened. */
export interface AttachmentFile extends UploadFile {
  /** The file's own key in its message: sending it again under the same key is the same attachment. */
  key?: string;
  /** A sent message's file: it never shows on the chat's draft. */
  forMessage?: boolean;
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
      const { hostId } = (e as ApiError).body as { hostId: string };
      const isOnline = (): boolean => usePresenceStore.getState().hosts[hostId]?.online === true;
      if (isOnline()) throw e;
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
  progress?: UploadProgress,
): Promise<{ ok: true; ref: UploadedAttachment }> {
  const parts = [{ field: 'file', name: file.name, source: file.source }];
  if (file.model) parts.push({ field: 'model', name: file.model.name, source: file.model.source });
  const fields = {
    ...(file.key === undefined ? {} : { key: file.key }),
    ...(file.forMessage ? { for: 'message' } : {}),
  };
  return holdForHost(
    () =>
      request(path, {
        method: 'POST',
        form: { fields, parts },
        timeoutMs: HAND_OVER_TIMEOUT_MS,
        // Under its key it is the same attachment however often it arrives.
        repeatable: file.key !== undefined,
        signal,
        ...(progress
          ? {
              onProgress: (sent: number, total: number) => progress(total === 0 ? 1 : sent / total),
            }
          : {}),
      }),
    signal,
  );
}
