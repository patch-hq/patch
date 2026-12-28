import { changeNow } from '../changes/index.js';
import { useChatStore } from '../chat/store.js';
import type { PermissionAnswer } from './sensitiveCard.js';

/** Send a person's answer to an approval, and settle its card at once so it cannot be answered twice. */
export function answerPermission(
  request: { chatId: string; requestId: string; branchId?: string },
  answer: PermissionAnswer,
  reason?: string,
): void {
  const { chatId, requestId, branchId } = request;
  const approve = answer !== 'deny';
  changeNow('chat.answer', {
    type: 'chat.permission_response',
    chatId,
    requestId,
    approve,
    decision: answer,
    ...(reason ? { reason } : {}),
  });
  const chats = useChatStore.getState();
  if (branchId === undefined)
    chats.resolvePermission(chatId, requestId, approve ? 'approve' : 'deny');
  else chats.resolveSideThreadPermission(chatId, branchId, requestId);
}
