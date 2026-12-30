import { submitChange } from '../changes/index.js';
import { sendRefused, storageWorked } from '../lib/storageRefused.js';
import { answerId, answerLane } from '../changes/kinds.js';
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

/** Whether the device could keep the answer, which is said when it could not. */
function send(
  { chatId, requestId }: AnsweredRequest,
  answer: PermissionAnswer,
  reason: string | undefined,
  check: CheckProof | undefined,
): Promise<boolean> {
  // An approval refused or still on its way holds the lane, and what the person pressed last is their answer.
  outbox.discard(answerLane(chatId, requestId), answerId(requestId, true));
  return submitChange('chat.answer', {
    type: 'chat.permission_response',
    chatId,
    requestId,
    approve: answer !== 'deny',
    decision: answer,
    ...(reason ? { reason } : {}),
    ...(check ? { check } : {}),
  }).then(
    () => {
      storageWorked();
      return true;
    },
    (err: unknown) => {
      sendRefused(err);
      return false;
    },
  );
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
  setAnswering(request.requestId, 'sent');
  const sent = send(request, answer, undefined, check);
  const stop = outbox.subscribe((change) => {
    if (change.type === 'failed' && change.entry.localId === request.requestId) {
      stop();
      const { message, detail } = change.entry.failure!;
      setAnswering(request.requestId, { refused: detail ?? message });
    } else if (
      change.type === 'remove' &&
      change.localId === request.requestId &&
      change.lane === lane
    ) {
      stop();
      setAnswering(request.requestId, null);
      // The host's echo says which answer it took, and settles a chat's own card; a side thread's it does not reach.
      if (change.delivered && request.branchId !== undefined) settle(request, answer);
    }
  });
  void sent.then((kept) => {
    if (kept) return;
    stop();
    setAnswering(request.requestId, null);
  });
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
  const under = useCheckStore.getState().answering[requestId];
  if (answer !== 'deny' && (under === 'checking' || under === 'sent')) return;
  if (answer === 'deny' || request.what === undefined || serverLacksCheck()) {
    setAnswering(requestId, null);
    void send(request, answer, reason, undefined);
    settle(request, answer);
    return;
  }
  useCheckStore.setState({ notice: null });
  setAnswering(requestId, 'checking');
  try {
    const checked = await proveAnswer(requestId, answer, request.what);
    // Denied while the system's window was open: that is the answer.
    if (useCheckStore.getState().answering[requestId] !== 'checking') return;
    if (!checked.ok) {
      setAnswering(requestId, checked.stop);
      if (checked.stop === 'unknown-device') {
        const asked = await askToBeAllowed();
        if (asked !== 'asked') setAnswering(requestId, asked);
      }
    } else if (checked.proof) sendChecked(request, answer, checked.proof);
    else {
      setAnswering(requestId, null);
      void send(request, answer, reason, undefined);
      settle(request, answer);
    }
  } catch (e) {
    setAnswering(requestId, null);
    platform().toast.error(errorCopy.failed('permission'), { detail: e as Error });
  }
}
