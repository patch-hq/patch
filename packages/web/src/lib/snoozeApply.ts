// Applying a snooze on the web (spec/04 § Snooze): the rules live in `@patch/wire`;
// this supplies the store, the request, the toast and the move off the open chat.

import type { NavigateFunction } from 'react-router-dom';
import {
  SNOOZE_UNTIL_COMPLETE,
  needsGoal,
  runSnooze,
  type SnoozeGoalDeps,
  type SnoozeRequest,
} from '@patch/wire';
import { api } from '../api/rest.js';
import { useChatStore } from '../stores/chatStore.js';
import { useUiStore } from '../stores/uiStore.js';
import type { ChatRow } from '../stores/types.js';
import { navigateAfterArchive } from './archiveNav.js';
import { deriveChatTitle } from './chatTitle.js';
import { stripMarkdown } from './stripMarkdown.js';

export function snoozeDeps(navigate: NavigateFunction): SnoozeGoalDeps {
  return {
    setLocal: (chatId, until) => useChatStore.getState().patchRow(chatId, { snoozedUntil: until }),
    request: (chatId, until, setId, waitForSet) => api.snoozeChat(chatId, until, setId, waitForSet),
    toast: (title, undo) => useUiStore.getState().pushNotice(title, { label: 'Undo', run: undo }),
    error: (title, detail) => useUiStore.getState().pushError(title, { detail }),
    leave: (chatIds) => navigateAfterArchive(navigate, chatIds),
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

export function chatName(row: ChatRow): string {
  return stripMarkdown(deriveChatTitle(row.name ?? null));
}

export function snooze(navigate: NavigateFunction, req: SnoozeRequest): void {
  void runSnooze(snoozeDeps(navigate), req);
}

/** "Snooze until done" from a menu: at once, or on the sheet's goal step for a chat with nothing to wait on. */
export function snoozeUntilDone(row: ChatRow, navigate: NavigateFunction): void {
  if (needsGoal(row)) {
    useUiStore.getState().openSnoozeSheet({ kind: 'chat', chatId: row.chatId, step: 'goal' });
    return;
  }
  snooze(navigate, {
    targets: [row],
    until: SNOOZE_UNTIL_COMPLETE,
    name: chatName(row),
    scope: 'chat',
  });
}
