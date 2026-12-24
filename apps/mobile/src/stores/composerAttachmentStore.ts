// The phone's draft attachments: the shared store over picked files, previewed from their uri and uploaded through the REST api.

import { attachmentFile } from '../lib/attachmentFile';
import {
  configureDrafts,
  createAttachmentStore,
  type AttachmentFiles,
  type DraftAttachment,
  type DraftsPlatform,
} from '@patch/client';
import { api } from '../api/rest';
import { downscaleImage } from '../lib/imageResize';
import { useDictationSessionStore } from '../lib/dictationSession';

export { NO_ATTACHMENTS, attachmentKindForMime, type AttachmentTarget } from '@patch/client';

export interface PhoneFile {
  uri: string;
  name: string;
  mimeType: string;
  width?: number;
  height?: number;
}

export type PendingAttachment = DraftAttachment<PhoneFile>;

const files: AttachmentFiles<PhoneFile> = {
  describe: (file) => ({
    name: file.name,
    mimeType: file.mimeType,
    ...(file.mimeType.startsWith('image/') ? { preview: file.uri } : {}),
  }),
  releasePreview: () => undefined,
  upload: async (target, file, key, signal) => {
    const up = file.mimeType.startsWith('image/') ? await downscaleImage(file) : file;
    const sent = { ...attachmentFile(up), key };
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
  takeAttachmentUpload,
  endAttachmentUpload,
} = createAttachmentStore(files);

const phoneDraftsPlatform: DraftsPlatform = {
  attachments: useComposerAttachmentStore,
  holds: (id) => {
    const target = useDictationSessionStore.getState().session?.target;
    return target?.draft === true && target.key === id;
  },
  newChatRoute: (id) => `/new-chat?draftId=${encodeURIComponent(id)}`,
};

configureDrafts(phoneDraftsPlatform);
