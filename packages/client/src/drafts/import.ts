// Drafts a surface kept in an older place, written to where the stores read them and marked imported: the
// first list the server sends settles each one, the server's copy standing where it has one and the draft
// being sent where it has none. A surface calls these before `configureClient`, so the stores start with them.

import { COMPOSER_DRAFT_PREFIX, COMPOSER_IMPORTED_KEY } from './composerDraftStore.js';
import {
  NEW_CHAT_DRAFTS_KEY,
  NEW_CHAT_IMPORTED_KEY,
  type NewChatDraft,
} from './newChatDraftStore.js';
import type { KeyValueStorage } from '../platform.js';
import { hasDraftText } from './text.js';

/** A stored value that cannot be read is told of and read as `fallback`: what it held is gone either way. */
function readJson<T>(storage: KeyValueStorage, key: string, fallback: T): T {
  const raw = storage.getString(key);
  if (raw === undefined) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch (err) {
    console.error(`${key} could not be read and was dropped:`, err);
    return fallback;
  }
}

function markImported(storage: KeyValueStorage, key: string, ids: string[]): void {
  const held = readJson<string[]>(storage, key, []);
  storage.set(key, JSON.stringify([...new Set([...held, ...ids])]));
}

/** `chatId` -> unsent text. */
export function importComposerDrafts(
  storage: KeyValueStorage,
  drafts: Record<string, string>,
): void {
  const ids = Object.keys(drafts).filter((id) => hasDraftText(drafts[id]!));
  for (const id of ids) storage.set(COMPOSER_DRAFT_PREFIX + id, drafts[id]!);
  markImported(storage, COMPOSER_IMPORTED_KEY, ids);
}

/** New-chat drafts, first listed first. */
export function importNewChatDrafts(storage: KeyValueStorage, imported: NewChatDraft[]): void {
  const held = readJson<{ drafts: Record<string, NewChatDraft>; order: string[] }>(
    storage,
    NEW_CHAT_DRAFTS_KEY,
    { drafts: {}, order: [] },
  );
  const ids = imported.map((d) => d.id);
  storage.set(
    NEW_CHAT_DRAFTS_KEY,
    JSON.stringify({
      drafts: { ...held.drafts, ...Object.fromEntries(imported.map((d) => [d.id, d])) },
      order: [...ids, ...held.order.filter((id) => !ids.includes(id))],
    }),
  );
  markImported(
    storage,
    NEW_CHAT_IMPORTED_KEY,
    imported.filter((d) => hasDraftText(d.text)).map((d) => d.id),
  );
}
