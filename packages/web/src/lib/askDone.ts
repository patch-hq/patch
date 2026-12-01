// "Done" for a patch_ask_human (spec/04 § Current status): the user did what the
// agent asked. The host clears the ask, tells the agent and restores the snooze.

import { threadRowState } from '@patch/wire';
import { api } from '../api/rest.js';
import { useUiStore } from '../stores/uiStore.js';
import { failed } from './errorCopy.js';
import type { ChatRow } from '../stores/types.js';

/** Whether the chat has a declared action request outstanding. */
export function isAskOutstanding(row: ChatRow | undefined): boolean {
  return row !== undefined && threadRowState(row) === 'question';
}

export function pressAskReject(chatId: string, comment?: string): void {
  void api
    .askReject(chatId, comment)
    .catch((e: Error) => useUiStore.getState().pushError(failed('reject'), undefined, e.message));
}

export function pressAskDone(chatId: string, comment?: string): void {
  void api
    .askDone(chatId, comment)
    .catch((e: Error) =>
      useUiStore.getState().pushError(failed('mark done'), undefined, e.message),
    );
}
