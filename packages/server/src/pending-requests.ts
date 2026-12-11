// What a chat is waiting on a person for: the one definition every reader of
// a chat's open requests uses (surfaces' history, `patch_peek`, `patch_history`).

import type { WireEvent } from '@patch/wire';
import { QUESTION_TOOL, type ChatLogStore } from './chat-log-store.js';
import type { ChatRegistry } from './chat-registry.js';

/**
 * The requests on a chat still open for `branchId` (the active branch when
 * omitted). A question stays open until answered; an approval is open only
 * while the chat waits on it.
 */
export function pendingRequests(
  store: Pick<ChatLogStore, 'openRequests'>,
  chatId: string,
  row: ReturnType<ChatRegistry['get']>,
  branchId?: string,
): WireEvent[] {
  const activeBranchId = row?.activeBranchId ?? undefined;
  const branch = branchId ?? activeBranchId;
  const waiting = row?.chatStatus?.state === 'waiting_for_user';
  return store.openRequests(chatId).filter((r) => {
    if (r.type !== 'chat.permission_request') return waiting;
    if (!waiting && r.request.tool !== QUESTION_TOOL) return false;
    return branch === undefined || (r.branchId ?? activeBranchId) === branch;
  });
}
