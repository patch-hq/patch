// The new-chat screen's text used to be kept as one more chat's composer draft, under the id `new`. It becomes a new-chat draft.

import { hasDraftText, importNewChatDrafts, newDraftId, type KeyValueStorage } from '@patch/client';

export const LEGACY_NEW_CHAT_KEY = 'patch.composerDraft:new';

export function migrateLegacyNewChatDraft(storage: KeyValueStorage): void {
  const text = storage.getString(LEGACY_NEW_CHAT_KEY);
  if (text === undefined) return;
  storage.remove(LEGACY_NEW_CHAT_KEY);
  if (!hasDraftText(text)) return;
  const id = newDraftId();
  importNewChatDrafts(storage, [{ id, folder: '', text, updatedAt: Date.now() }]);
}
