// Drafts the web kept as one blob each, moved to where the shared stores read them. Each blob is read,
// handed over and removed, so this does nothing once it has run.

import {
  importComposerDrafts,
  importNewChatDrafts,
  type KeyValueStorage,
  type NewChatDraft,
} from '@patch/client';

export const COMPOSER_DRAFTS_BLOB = 'patch.composer-drafts-cache.v1';
export const NEW_CHAT_DRAFTS_BLOB = 'patch.drafts.v1';

function takeBlob<T>(storage: KeyValueStorage, key: string): T | undefined {
  const raw = storage.getString(key);
  if (raw === undefined) return undefined;
  storage.remove(key);
  try {
    return JSON.parse(raw) as T;
  } catch (err) {
    console.error(`drafts in ${key} could not be read and were dropped:`, err);
    return undefined;
  }
}

export function migrateWebDrafts(storage: KeyValueStorage): void {
  const composer = takeBlob<Record<string, string>>(storage, COMPOSER_DRAFTS_BLOB);
  if (composer) importComposerDrafts(storage, composer);
  const newChat = takeBlob<{ drafts: Record<string, NewChatDraft>; order: string[] }>(
    storage,
    NEW_CHAT_DRAFTS_BLOB,
  );
  if (newChat) {
    const listed = newChat.order.filter((id) => id in newChat.drafts);
    const rest = Object.keys(newChat.drafts).filter((id) => !listed.includes(id));
    importNewChatDrafts(
      storage,
      [...listed, ...rest].map((id) => ({ ...newChat.drafts[id]!, id })),
    );
  }
}
