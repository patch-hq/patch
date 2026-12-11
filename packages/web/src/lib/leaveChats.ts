// Putting a chat away (archive, hide, snooze, delete) takes it off the screen
// (spec/04 § Lifecycle). The tab you are on moves to the next chat in the
// sidebar's order, or to the new-chat screen when none is left; every other tab
// showing the chat closes.

import { useEffect } from 'react';
import { chatIdOf, focusedRef } from '../model/select.js';
import { useChatStore } from '../stores/chatStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useUiStore } from '../stores/uiStore.js';
import type { Ref } from '../model/types.js';
import { nextChatAfterArchive } from './chatGroups.js';
import { openRef } from './open.js';

/**
 * Call BEFORE the rows flip: the next chat is a position in the list as it
 * still stands. The move is an ordinary open, so a next chat already on screen
 * is focused rather than doubled; closing then prunes the chat from every tab's
 * history, so Back never returns to it.
 */
export function leaveChats(chatIds: readonly string[]): void {
  const gone = new Set(chatIds);
  const isGone = (ref: Ref): boolean => {
    const id = chatIdOf(ref);
    return id !== null && gone.has(id);
  };
  const shown = focusedRef(useLayoutStore.getState());
  if (shown && isGone(shown)) {
    const { attentionOnly, chatSort, groupSort } = useUiStore.getState();
    const next = nextChatAfterArchive(
      Object.values(useChatStore.getState().chats),
      chatIdOf(shown)!,
      chatIds,
      attentionOnly,
      { chatSort, groupSort },
    );
    openRef(next === null ? { kind: 'newChat' } : { kind: 'chat', chatId: next });
  }
  useLayoutStore.getState().closeWhere(isGone);
}

/**
 * Another surface putting a chat away reaches this one as the host's
 * `chat.state` flipping its row: the same move happens here. A row that first
 * arrives already archived (opened from its URL) was never put away from here.
 */
export function useLeaveWhenArchivedElsewhere(): void {
  useEffect(
    () =>
      useChatStore.subscribe((state, prev) => {
        if (state.chats === prev.chats) return;
        const flipped = Object.values(state.chats).filter((row) => {
          const before = prev.chats[row.chatId];
          return before !== undefined && before.status !== 'archived' && row.status === 'archived';
        });
        if (flipped.length > 0) leaveChats(flipped.map((r) => r.chatId));
      }),
    [],
  );
}
