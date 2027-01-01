// Keeps each deck in step with the requests waiting on its chat (spec/14 § Requests): a request that arrives opens the
// dock on it, and one that goes lets the deck move on. Read from the chat store, so a request that came with a replay
// of history is treated as any other.

import { requestCard } from '@patch/wire';
import type { PendingPermission } from '../chat/row.js';
import { useChatStore } from '../chat/store.js';
import { dockEntries } from './dock.js';
import { useDeckStore } from './deck.js';

const idsOf = (list: readonly PendingPermission[] | undefined): string[] =>
  (list ?? []).filter((p) => requestCard(p) !== 'question').map((p) => p.requestId);

function follow(
  chatId: string,
  branchId: string | undefined,
  now: readonly PendingPermission[] | undefined,
  before: readonly PendingPermission[] | undefined,
  words: boolean,
): void {
  if (now === before) return;
  const had = new Set(idsOf(before));
  const [added] = idsOf(now).filter((id) => !had.has(id));
  const key = branchId === undefined ? chatId : `${chatId}::${branchId}`;
  const entries = dockEntries(chatId, branchId);
  const deck = useDeckStore.getState();
  if (added !== undefined) deck.arrived(key, added, entries, words);
  else deck.received(key, entries, words);
}

/** `composerHasWords`: whether the person has typed in a chat's composer, which only the surface can look at. */
export function followRequests(composerHasWords: (chatId: string) => boolean): () => void {
  return useChatStore.subscribe((state, prev) => {
    for (const [chatId, row] of Object.entries(state.chats))
      follow(
        chatId,
        undefined,
        row.pendingPermissions,
        prev.chats[chatId]?.pendingPermissions,
        composerHasWords(chatId),
      );
    for (const [key, list] of Object.entries(state.sideThreadPermissions)) {
      const [chatId, branchId] = key.split('::');
      follow(chatId!, branchId, list, prev.sideThreadPermissions[key], false);
    }
  });
}
