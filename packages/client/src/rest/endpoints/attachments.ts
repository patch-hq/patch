import type { AttachmentRef } from '@patch/wire';
import { request } from '../request.js';
import {
  type AttachmentFile,
  type UploadProgress,
  HAND_OVER_TIMEOUT_MS,
  holdForHost,
  uploadAttachmentTo,
} from '../upload.js';

export const attachmentsApi = {
  /**
   * Upload one composer attachment. The server stores `file`, hands a copy to the host so the
   * agent can read it by path, registers it on the chat's composer draft (which fans it out to
   * every open surface) and returns the ref with its inline URL. `file.model` is the downscaled
   * copy the agent reads, sent only when a downscale happened.
   */
  uploadAttachment: (
    chatId: string,
    file: AttachmentFile,
    signal?: AbortSignal,
    progress?: UploadProgress,
  ) =>
    uploadAttachmentTo(
      `/api/chats/${encodeURIComponent(chatId)}/attachment`,
      file,
      signal,
      progress,
    ),
  /** Remove a chip before it was ever sent; 404s once the message has it. */
  deleteAttachment: (chatId: string, id: string) =>
    request<{ ok: true }>(
      `/api/chats/${encodeURIComponent(chatId)}/attachment/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),
  /** The ids just sent now belong to the message, not the draft. Deletes no bytes. */
  detachAttachments: (chatId: string, ids: string[]) =>
    request<{ ok: true }>(`/api/chats/${encodeURIComponent(chatId)}/attachments/detach`, {
      method: 'POST',
      repeatable: true,
      body: { ids },
    }),
  /** A new-chat draft has no chat yet, so its uploads stay on the server until `promoteNewChatDraftAttachments`. */
  uploadNewChatDraftAttachment: (draftId: string, file: AttachmentFile, signal?: AbortSignal) =>
    uploadAttachmentTo(
      `/api/new-chat-drafts/${encodeURIComponent(draftId)}/attachment`,
      file,
      signal,
    ),
  deleteNewChatDraftAttachment: (draftId: string, id: string) =>
    request<{ ok: true }>(
      `/api/new-chat-drafts/${encodeURIComponent(draftId)}/attachment/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),
  /** Moves every attachment the draft holds onto the chat and does the one host hand-off. */
  promoteNewChatDraftAttachments: (draftId: string, chatId: string, signal: AbortSignal) =>
    holdForHost(
      () =>
        request<{ ok: true; refs: AttachmentRef[] }>(
          `/api/new-chat-drafts/${encodeURIComponent(draftId)}/promote`,
          {
            method: 'POST',
            body: { chatId },
            timeoutMs: HAND_OVER_TIMEOUT_MS,
            repeatable: true,
            signal,
          },
        ),
      signal,
    ),
};
