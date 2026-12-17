// What a chat is waiting on a person for: the one definition every reader of
// a chat's open requests uses (surfaces' history, `patch_peek`, `patch_history`).

import type { WireEvent } from '@patch/wire';
import type { ChatSummary } from './chat-summary.js';
import { QUESTION_TOOL } from './record-rows.js';
import type { RecordStore } from './record-store.js';

/**
 * The requests on a chat still open for `branchId` (the active branch when
 * omitted). A question stays open until answered; an approval is open only
 * while the chat waits on it.
 */
export async function pendingRequests(
  records: Pick<RecordStore, 'openRequests'>,
  chatId: string,
  row: Pick<ChatSummary, 'activeBranchId' | 'chatStatus'> | undefined,
  branchId?: string,
): Promise<WireEvent[]> {
  const activeBranchId = row?.activeBranchId ?? undefined;
  const branch = branchId ?? activeBranchId;
  const waiting = row?.chatStatus?.state === 'waiting_for_user';
  return (await records.openRequests(chatId)).filter((r) => {
    if (r.type !== 'chat.permission_request') return waiting;
    if (!waiting && r.request.tool !== QUESTION_TOOL) return false;
    return branch === undefined || (r.branchId ?? activeBranchId) === branch;
  });
}
