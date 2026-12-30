// What a chat is waiting on a person for: the one definition every reader of
// a chat's open requests uses (surfaces' history, `patch_peek`, `patch_history`).

import type { WireEvent } from '@patch/wire';
import type { ChatSummary } from '@patch/wire';
import { turnPhase, type ChatStatusFacts } from './chat-status.js';
import { QUESTION_TOOL } from './record-rows.js';
import type { RecordStore } from './record-store.js';

/**
 * The requests on a chat still open for `branchId` (all of them when none is named). A question stays open until answered; an approval is open only
 * while the chat waits on it.
 */
export async function pendingRequests(
  records: Pick<RecordStore, 'openRequests'>,
  chatId: string,
  row: Pick<ChatSummary, 'chatStatus'> | undefined,
  branchId?: string,
): Promise<WireEvent[]> {
  const waiting = row?.chatStatus?.state === 'waiting_for_user';
  return (await records.openRequests(chatId)).filter((r) => {
    if (r.type !== 'chat.permission_request') return waiting;
    if (!waiting && r.request.tool !== QUESTION_TOOL) return false;
    return branchId === undefined || r.branchId === branchId;
  });
}

/** The ids of the requests the chat's host holds open, or undefined while only the host could say. */
export function openRequestIds(
  row: Pick<ChatSummary, 'chatStatus'>,
  { host }: Pick<ChatStatusFacts, 'host'>,
): string[] | undefined {
  const status = row.chatStatus;
  if (!status || turnPhase(status) === 'away' || status.state === 'queued_offline') return;
  const ids = host.requests.map((r) => r.id);
  // The status kept from before a server restart, which the host has yet to speak to.
  const unsaid = ids.length === 0 && !host.declaredQuestion;
  return status.state === 'waiting_for_user' && unsaid ? undefined : ids;
}
