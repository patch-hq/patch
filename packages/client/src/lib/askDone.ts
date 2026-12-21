// "Done" for a patch_ask_human (spec/04 § Current status): the user did what the
// agent asked. The host clears the ask and tells the agent; a snoozed chat drops back into its snooze.

import { threadRowState, errorCopy } from '@patch/wire';
import type { ChatRow } from '../chat/index.js';
import { platform } from '../platform.js';
import { api } from '../rest/endpoints/index.js';

/** Whether the chat has a declared action request outstanding. */
export function isAskOutstanding(row: ChatRow | undefined): boolean {
  return row !== undefined && threadRowState(row) === 'question';
}

export function pressAskReject(chatId: string): void {
  void api
    .askReject(chatId)
    .catch((e: Error) => platform().toast.error(errorCopy.failed('reject'), { detail: e }));
}

export function pressAskDone(chatId: string): void {
  void api
    .askDone(chatId)
    .catch((e: Error) => platform().toast.error(errorCopy.failed('mark done'), { detail: e }));
}
