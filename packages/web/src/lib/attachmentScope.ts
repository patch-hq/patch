import { providerConnectedForModel, usePreferencesStore } from '../stores/preferencesStore.js';
import { useChatStore } from '../stores/chatStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import {
  useComposerAttachmentStore,
  type AttachmentTarget,
} from '../stores/composerAttachmentStore.js';

export interface AttachmentScope {
  /** The key the draft's attachments are held under. */
  key: string;
  target: AttachmentTarget;
}

/** Where a composer's attachments live: a new chat's own draft, or an existing chat. */
export function attachmentScope(
  chatId: string,
  newChatDraftId: string | undefined,
  isNewChat: boolean,
): AttachmentScope {
  if (!isNewChat) return { key: chatId, target: { kind: 'chat', chatId } };
  const draftId = newChatDraftId ?? chatId;
  return { key: draftId, target: { kind: 'new-chat-draft', draftId } };
}

/** Attaching is refused while offline, while the chat's provider is signed out, or while its files are being moved to a freshly created chat. */
export function useAttachBlocked(
  scopeKey: string,
  chatId: string,
  selectedModel: string | undefined,
): boolean {
  const offline = usePresenceStore((s) => s.connection) !== 'connected';
  const storedModel = useChatStore((s) => s.chats[chatId]?.model);
  const signedOut =
    usePreferencesStore((s) =>
      providerConnectedForModel(s.shared, selectedModel ?? storedModel),
    ) === false;
  const resolving = useComposerAttachmentStore((s) => s.resolving[scopeKey] === true);
  return offline || signedOut || resolving;
}
