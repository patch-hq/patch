// The web's draft attachments: the shared store over `File`s, previewed as object URLs and uploaded through the REST api.

import { attachmentFile } from '../lib/attachmentFile.js';
import {
  createAttachmentStore,
  type AttachmentFiles,
  type DraftAttachment as SharedDraftAttachment,
  type DraftsPlatform,
} from '@patch/client';
import { api } from '../api/rest.js';
import { downscaleImageFile } from '../lib/imageResize.js';
import { useDictationSessionStore } from './dictationSessionStore.js';

export { NO_ATTACHMENTS, attachmentKindForMime, type AttachmentTarget } from '@patch/client';
export type DraftAttachment = SharedDraftAttachment<File>;

const files: AttachmentFiles<File> = {
  describe: (file) => ({
    name: file.name,
    mimeType: file.type,
    ...(file.type.startsWith('image/') ? { preview: URL.createObjectURL(file) } : {}),
  }),
  releasePreview: (url) => URL.revokeObjectURL(url),
  upload: async (target, file, key, signal) => {
    // The original is stored and shown; the agent gets a copy within its vision limits.
    const small = file.type.startsWith('image/') ? await downscaleImageFile(file) : file;
    const model = small === file ? undefined : small;
    const sent = { ...attachmentFile(file, model), key };
    return target.kind === 'chat'
      ? api.uploadAttachment(target.chatId, sent, signal)
      : api.uploadNewChatDraftAttachment(target.draftId, sent, signal);
  },
  remove: (target, id) =>
    target.kind === 'chat'
      ? api.deleteAttachment(target.chatId, id)
      : api.deleteNewChatDraftAttachment(target.draftId, id),
  detach: (chatId, ids) => api.detachAttachments(chatId, ids),
};

export const {
  useComposerAttachmentStore,
  waitForAttachmentUpload,
  endAttachmentUpload,
  landedKey,
} = createAttachmentStore(files);

export const webDraftsPlatform: DraftsPlatform = {
  attachments: useComposerAttachmentStore,
  holds: (id) => useDictationSessionStore.getState().session?.target.draftId === id,
  newChatRoute: (id) => `/chats/new?draft=${encodeURIComponent(id)}`,
};
