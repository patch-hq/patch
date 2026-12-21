// Drafts a surface kept in an older place, written to where the stores read them and marked owed to the server.
// A surface calls these before `configureClient`, so the stores start with them.

import { COMPOSER_DRAFT_PREFIX, COMPOSER_PENDING_KEY } from './composerDraftStore.js';
import {
  NEW_CHAT_DRAFTS_KEY,
  NEW_CHAT_PENDING_KEY,
  type NewChatDraft,
} from './newChatDraftStore.js';
import type { KeyValueStorage } from '../platform.js';
import { hasDraftText } from './text.js';

function owe(storage: KeyValueStorage, key: string, ids: string[]): void {
  const held = JSON.parse(storage.getString(key) ?? '[]') as string[];
  storage.set(key, JSON.stringify([...new Set([...held, ...ids])]));
}

/** `chatId` -> unsent text. */
export function importComposerDrafts(
  storage: KeyValueStorage,
  drafts: Record<string, string>,
): void {
  const ids = Object.keys(drafts).filter((id) => hasDraftText(drafts[id]!));
  for (const id of ids) storage.set(COMPOSER_DRAFT_PREFIX + id, drafts[id]!);
  owe(storage, COMPOSER_PENDING_KEY, ids);
}

/** New-chat drafts, first listed first. */
export function importNewChatDrafts(storage: KeyValueStorage, imported: NewChatDraft[]): void {
  const held = JSON.parse(storage.getString(NEW_CHAT_DRAFTS_KEY) ?? '{"drafts":{},"order":[]}') as {
    drafts: Record<string, NewChatDraft>;
    order: string[];
  };
  const ids = imported.map((d) => d.id);
  storage.set(
    NEW_CHAT_DRAFTS_KEY,
    JSON.stringify({
      drafts: { ...held.drafts, ...Object.fromEntries(imported.map((d) => [d.id, d])) },
      order: [...ids, ...held.order.filter((id) => !ids.includes(id))],
    }),
  );
  owe(
    storage,
    NEW_CHAT_PENDING_KEY,
    imported.filter((d) => hasDraftText(d.text)).map((d) => d.id),
  );
}
