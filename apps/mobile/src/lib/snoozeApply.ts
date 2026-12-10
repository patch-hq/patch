// Applying a snooze on the phone (spec/04 § Snooze): the rules live in `@patch/wire`;
// this supplies the store, the request, the toast and the move off the open chat.

import {
  isReservedSpecialThread,
  runSnooze,
  type SnoozeGoalDeps,
  type SnoozeRequest,
} from '@patch/wire';
import type { ChatRow } from '../stores/types';
import { useChatStore } from '../stores/chatStore';
import { useUiStore } from '../stores/uiStore';
import { api } from '../api/rest';
import { navigateAfterSnooze } from './snoozeNav';

export function snoozeDeps(): SnoozeGoalDeps {
  return {
    setLocal: (chatId, until) => useChatStore.getState().setSnoozed(chatId, until),
    request: (chatId, until, setId, waitForSet) => api.snoozeChat(chatId, until, setId, waitForSet),
    toast: (title, undo) => useUiStore.getState().pushSnoozeToast(title, undo),
    error: (title, detail) => useUiStore.getState().pushError(title, { detail }),
    leave: (chatIds) => navigateAfterSnooze(chatIds),
    setGoal: async (chatId, goal) => {
      useChatStore.getState().setGoal(chatId, goal);
      try {
        await api.setGoal(chatId, goal);
      } catch (e) {
        useChatStore.getState().setGoal(chatId, null);
        throw e;
      }
    },
  };
}

export function snooze(req: SnoozeRequest): void {
  void runSnooze(snoozeDeps(), req);
}

/**
 * Every chat a project snooze reaches: the folder's chats that are not special
 * threads and not archived or deleted — snoozed and pinned ones included.
 */
export function chatsInFolder(all: ChatRow[], folder: string): ChatRow[] {
  return all
    .filter(
      (c) =>
        c.folder === folder &&
        !isReservedSpecialThread(c.chatId) &&
        c.status !== 'archived' &&
        (c.status as string) !== 'deleted',
    )
    .sort((a, b) => b.lastUpdated - a.lastUpdated || (a.chatId < b.chatId ? -1 : 1));
}
