// Putting a chat away (archive, hide, snooze, delete) takes it off the screen:
// its tabs close and nothing opens in their place; a neighbouring tab, if any, takes focus.

import { useEffect } from 'react';
import { chatIdOf } from '../model/select.js';
import { useChatStore } from '../stores/chatStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';

/** Close every tab showing one of `chatIds`, its tools and files included, and drop it from history. */
export function closeChatTabs(chatIds: readonly string[]): void {
  const gone = new Set(chatIds);
  useLayoutStore.getState().closeWhere((ref) => {
    const id = chatIdOf(ref);
    return id !== null && gone.has(id);
  });
}

/**
 * Another surface putting a chat away reaches this one as the host's
 * `chat.state` flipping its row: its tabs close here too. A row that first
 * arrives already archived (opened from its URL) was never put away from here.
 */
export function useCloseWhenArchivedElsewhere(): void {
  useEffect(
    () =>
      useChatStore.subscribe((state, prev) => {
        if (state.chats === prev.chats) return;
        const flipped = Object.values(state.chats).filter((row) => {
          const before = prev.chats[row.chatId];
          return before !== undefined && before.status !== 'archived' && row.status === 'archived';
        });
        if (flipped.length > 0) closeChatTabs(flipped.map((r) => r.chatId));
      }),
    [],
  );
}
