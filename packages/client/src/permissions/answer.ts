import { changeNow } from '../changes/index.js';
import { answerLane } from '../changes/kinds.js';
import { askToBeAllowed, proveAnswer, serverLacksCheck } from '../check/flow.js';
import { setAnswering, useCheckStore } from '../check/store.js';
import { useChatStore } from '../chat/store.js';
import { outbox } from '../delivery/outbox.js';
import { platform } from '../platform.js';
import { errorCopy, type CheckProof } from '@patch/wire';
import type { PermissionAnswer } from './sensitiveCard.js';

export interface AnsweredRequest {
  chatId: string;
  requestId: string;
  branchId?: string;
  /** What a sensitive card asks, which the device's check shows. Absent for a card that is not sensitive: it is never checked. */
  what?: string | undefined;
}

function send(
  { chatId, requestId }: AnsweredRequest,
  answer: PermissionAnswer,
  reason: string | undefined,
  check: CheckProof | undefined,
): void {
  changeNow('chat.answer', {
    type: 'chat.permission_response',
    chatId,
    requestId,
    approve: answer !== 'deny',
    decision: answer,
    ...(reason ? { reason } : {}),
    ...(check ? { check } : {}),
  });
}

function settle({ chatId, requestId, branchId }: AnsweredRequest, answer: PermissionAnswer): void {
  const chats = useChatStore.getState();
  if (branchId === undefined)
    chats.resolvePermission(chatId, requestId, answer === 'deny' ? 'deny' : 'approve');
  else chats.resolveSideThreadPermission(chatId, branchId, requestId);
}

/** A checked answer stays open until the host has it: the server may refuse the proof, and the card then waits for another press. */
function sendChecked(request: AnsweredRequest, answer: PermissionAnswer, check: CheckProof): void {
  const lane = answerLane(request.chatId, request.requestId);
  if (outbox.get(lane, request.requestId)?.failure) outbox.discard(lane, request.requestId);
  setAnswering(request.requestId, 'sent');
  const stop = outbox.subscribe((change) => {
    if (change.type === 'failed' && change.entry.localId === request.requestId) {
      stop();
      setAnswering(request.requestId, { refused: change.entry.failure?.message ?? '' });
    } else if (
      change.type === 'remove' &&
      change.localId === request.requestId &&
      change.lane === lane
    ) {
      stop();
      setAnswering(request.requestId, null);
      if (change.delivered) settle(request, answer);
    }
  });
  send(request, answer, undefined, check);
}

/**
 * Send a person's answer to an approval. A deny, and an approval that needs no check, settle the card at once so it
 * cannot be answered twice; an approval that does waits for its check (`proveAnswer`) and stays open if that stops.
 */
export async function answerPermission(
  request: AnsweredRequest,
  answer: PermissionAnswer,
  reason?: string,
): Promise<void> {
  const { requestId } = request;
  if (answer === 'deny' || request.what === undefined || serverLacksCheck()) {
    send(request, answer, reason, undefined);
    settle(request, answer);
    return;
  }
  useCheckStore.setState({ notice: null });
  setAnswering(requestId, 'checking');
  try {
    const checked = await proveAnswer(requestId, answer, request.what);
    if (!checked.ok) {
      setAnswering(requestId, checked.stop);
      if (checked.stop === 'unknown-device') {
        const asked = await askToBeAllowed();
        if (asked !== 'asked') setAnswering(requestId, asked);
      }
    } else if (checked.proof) sendChecked(request, answer, checked.proof);
    else {
      setAnswering(requestId, null);
      send(request, answer, reason, undefined);
      settle(request, answer);
    }
  } catch (e) {
    setAnswering(requestId, null);
    platform().toast.error(errorCopy.failed('permission'), { detail: e as Error });
  }
}
