// Putting a chat away (archive, hide, snooze, delete) takes it off the screen
// (spec/04 § Lifecycle). The group you are on moves to the next chat in the
// sidebar's order, or to a new chat when none is left; every other group or tab
// showing the chat closes.

import { useEffect } from 'react';
import { chatIdOf, focusedSubject } from '../model/select.js';
import { rowsMoved, useChatStore } from '@patch/client';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useUiStore } from '../stores/uiStore.js';
import type { Ref } from '../model/types.js';
import { nextChatAfterArchive } from './chatGroups.js';
import { newDraft } from '../model/workspace.js';
import { openRef } from './open.js';

/**
 * Call BEFORE the rows flip: the next chat is a position in the list as it
 * still stands. The move is an ordinary open, so a next chat already on screen
 * is focused rather than doubled; closing then discards the chat's workspace and
 * forgets it in the history, so Back never returns to it.
 */
export function leaveChats(chatIds: readonly string[]): void {
  const gone = new Set(chatIds);
  const isGone = (ref: Ref): boolean => {
    const id = chatIdOf(ref);
    return id !== null && gone.has(id);
  };
  const shown = focusedSubject(useLayoutStore.getState());
  if (isGone(shown)) {
    const { attentionOnly, chatSort, groupSort } = useUiStore.getState();
    const next = nextChatAfterArchive(
      Object.values(useChatStore.getState().chats),
      chatIdOf(shown)!,
      chatIds,
      attentionOnly,
      { chatSort, groupSort },
    );
    openRef(next === null ? newDraft() : { kind: 'chat', chatId: next });
  }
  useLayoutStore.getState().closeWhere(isGone);
}

/**
 * Another surface putting a chat away reaches this one as the host's
 * `chat.state` flipping its row: the same move happens here. A row that first
 * arrives already archived (opened from its URL) was never put away from here.
 */
export function useLeaveWhenArchivedElsewhere(): void {
  useEffect(() => {
    const status = new Map(
      Object.values(useChatStore.getState().chats).map((r) => [r.chatId, r.status]),
    );
    return rowsMoved.subscribe(({ ids, rows }) => {
      const flipped = ids.filter((id) => {
        const before = status.get(id);
        const now = rows[id]?.status;
        if (now === undefined) status.delete(id);
        else status.set(id, now);
        return before !== undefined && before !== 'archived' && now === 'archived';
      });
      if (flipped.length > 0) leaveChats(flipped);
    });
  }, []);
}
