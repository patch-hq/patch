// The user's answer to a declared ask (spec/04 § Current status): "I've done it" or Reject.

import { threadRowState, errorCopy } from '@patch/wire';
import { api } from '../api/rest';
import { useUiStore } from '../stores/uiStore';
import type { ChatRow } from '../stores/types';

/** Whether the chat has a declared action request outstanding. */
export function isAskOutstanding(row: ChatRow | undefined): boolean {
  return row !== undefined && threadRowState(row) === 'question';
}

export function pressAskReject(chatId: string): void {
  void api
    .askReject(chatId)
    .catch((e: Error) =>
      useUiStore.getState().pushError(errorCopy.failed('reject'), { detail: e.message }),
    );
}

export function pressAskDone(chatId: string): void {
  void api
    .askDone(chatId)
    .catch((e: Error) =>
      useUiStore.getState().pushError(errorCopy.failed('mark done'), { detail: e.message }),
    );
}
