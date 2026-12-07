import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CONTINUE_TEXT, errorCopy, queueRefusedCopy } from '@patch/wire';
import type { PatchWs } from '../api/ws.js';
import { deliveryTracker } from '../lib/deliveryTracker.js';
import { permissionDeliveryTracker } from '../lib/permissionDeliveryTracker.js';
import { resnoozeTarget } from '../lib/resnoozeAfterAnswer.js';
import { sendMessage } from '../lib/sendQueue.js';
import { applySnooze } from '../lib/snoozeApply.js';
import { isLocalIdSettled, useChatStore, type ChatEventEntry } from '../stores/chatStore.js';
import { useComposerDraftStore } from '../stores/composerDraftStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { isSweepablePermission } from './timeline/timelineShared.js';

/**
 * What the user does to the open chat's pending things: answer permission and
 * question cards, and manage queued messages. Every handler keeps its identity
 * across renders — the memoised transcript rows depend on it.
 */
/** Interrupt the running turn so this queued message and those above it go in now. */
export function usePromote(chatId: string, ws: PatchWs | null): (localId: string) => void {
  const pushError = useUiStore((s) => s.pushError);
  return useCallback(
    (localId: string): void => {
      if (!ws) return;
      try {
        ws.send({ type: 'chat.promote_request', chatId, localId });
      } catch (err) {
        pushError(errorCopy.failed('promote'), { detail: (err as Error).message });
      }
    },
    [ws, chatId, pushError],
  );
}

export function useChatActions(
  chatId: string,
  ws: PatchWs | null,
  timeline: readonly ChatEventEntry[],
) {
  const navigate = useNavigate();
  const pushError = useUiStore((s) => s.pushError);
  const resolvePermission = useChatStore((s) => s.resolvePermission);
  // The approve-all sweep reads the latest timeline at click time.
  const timelineRef = useRef(timeline);
  timelineRef.current = timeline;

  // `answers` is only set for an AskUserQuestion card; the wire carries them on
  // the existing `approve_with_edits` channel (spec/03 § Answering with content).
  const handlePermission = useCallback(
    (
      requestId: string,
      approve: boolean,
      answers?: Record<string, string>,
      sessionAllow?: boolean,
      reason?: string,
    ): void => {
      if (!ws) {
        pushError(errorCopy.title('notConnected'));
        return;
      }
      try {
        // Via the tracker, not a bare send: a response down a zombie socket is
        // redelivered until the host's echo is seen.
        permissionDeliveryTracker.send(
          answers
            ? {
                type: 'chat.permission_response',
                chatId,
                requestId,
                approve: true,
                decision: 'approve_with_edits',
                editedNewString: JSON.stringify(answers),
              }
            : sessionAllow
              ? {
                  type: 'chat.permission_response',
                  chatId,
                  requestId,
                  approve: true,
                  decision: 'approve_with_session_allow',
                }
              : {
                  type: 'chat.permission_response',
                  chatId,
                  requestId,
                  approve,
                  ...(!approve && reason ? { decision: 'deny' as const, reason } : {}),
                },
          (event) => ws.send(event),
        );
        // Optimistic: badge and waiting-pill drop now; `answers` ride along so a
        // resolved question card still shows its picks after a remount.
        resolvePermission(chatId, requestId, approve ? 'approve' : 'deny', answers);
        // The right-rail DiffPanel shows the same request; resolving from either
        // must tear down the other or its stale Approve throws a Monaco error.
        useUiStore.getState().clearPendingDiffForChat(chatId, requestId);
      } catch (err) {
        pushError(errorCopy.failed('permission'), { detail: (err as Error).message });
      }
    },
    [ws, chatId, pushError, resolvePermission],
  );

  // A one-off sweep of what is outstanding now. Question cards are skipped: no
  // blanket approval can honestly answer them.
  const handleApproveAllPending = useCallback((): void => {
    timelineRef.current
      .filter(isSweepablePermission)
      .forEach((e) => handlePermission(e.requestId as string, true));
  }, [handlePermission]);

  // Approve-all only earns its place with more than one request to sweep.
  const pendingApprovalCount = useMemo(
    () => timeline.reduce((n, e) => (isSweepablePermission(e) ? n + 1 : n), 0),
    [timeline],
  );

  const handleQuestionAnswer = useCallback(
    (requestId: string, answers: Record<string, string>): void => {
      handlePermission(requestId, true, answers);
    },
    [handlePermission],
  );

  // Answer, then snooze again for as long as the snooze that woke the chat.
  const handleQuestionAnswerAndSnooze = useCallback(
    (requestId: string, answers: Record<string, string>): void => {
      const current = useChatStore.getState().chats[chatId];
      const until = resnoozeTarget(current, Date.now());
      if (!current || until === null) {
        pushError(errorCopy.failed('snooze'), { detail: 'no snooze to repeat' });
        return;
      }
      handlePermission(requestId, true, answers);
      applySnooze({
        targets: [current],
        until,
        name: current.name ?? 'Chat',
        isProject: false,
        navigate,
      });
    },
    [chatId, handlePermission, navigate, pushError],
  );

  const handleQuestionCancel = useCallback(
    (requestId: string): void => {
      handlePermission(requestId, false);
    },
    [handlePermission],
  );

  const handleQuestionActivity = useCallback((): void => {
    ws?.send({ type: 'chat.question_activity', chatId });
  }, [ws, chatId]);

  // The queued row leaves the list on the server's `chat.dequeued`, or stays
  // with an error if it refuses (`chat.queue_refused`).
  const handleUnqueue = useCallback(
    (localId: string): void => {
      if (!ws) return;
      try {
        ws.send({ type: 'chat.unqueue_request', chatId, localId });
      } catch (err) {
        pushError(errorCopy.failed('unqueue'), { detail: (err as Error).message });
      }
    },
    [ws, chatId, pushError],
  );

  // The queued message whose ↑ is hovered or focused: it and every one above it
  // are what Send now would send.
  const [promoteHover, setPromoteHover] = useState<string | null>(null);

  const handlePromote = usePromote(chatId, ws);

  // Held here, not on the row: a queued row is re-keyed when it starts running,
  // which is exactly when a lost edit has to reach the composer.
  const [queuedEdit, setQueuedEdit] = useState<{ localId: string; text: string } | null>(null);
  const handleQueuedDraft = useCallback((localId: string, text: string | null): void => {
    setQueuedEdit(text === null ? null : { localId, text });
  }, []);

  // The message left the queue while its editor was open: it went in (or was
  // removed) with its OLD text. Close the editor, say so, and keep the edit.
  useEffect(() => {
    if (!queuedEdit) return;
    const still = timeline.find((e) => e.kind === 'message' && e.localId === queuedEdit.localId);
    if (still?.queued) return;
    pushError(
      still || isLocalIdSettled(chatId, queuedEdit.localId)
        ? errorCopy.title('messageSent')
        : errorCopy.title('messageGone'),
      { detail: 'Your edit is in the composer' },
    );
    useComposerDraftStore.getState().insertLine(chatId, queuedEdit.text);
    setQueuedEdit(null);
  }, [timeline, queuedEdit, pushError, chatId]);

  // Each edit sent and not yet confirmed, so a refusal can put it back in the composer.
  const sentEdits = useRef(new Map<string, string>());
  const queueRefusal = useChatStore((s) => s.queueRefusal);
  const seenRefusal = useRef(queueRefusal?.nonce ?? 0);
  useEffect(() => {
    if (!queueRefusal || queueRefusal.nonce === seenRefusal.current) return;
    seenRefusal.current = queueRefusal.nonce;
    if (queueRefusal.chatId !== chatId) return;
    const refused = queueRefusedCopy(queueRefusal.action, queueRefusal.reason);
    pushError(refused.title, { detail: refused.detail });
    if (queueRefusal.action === 'edit') {
      const text = sentEdits.current.get(queueRefusal.localId);
      if (text !== undefined) useComposerDraftStore.getState().insertLine(chatId, text);
    }
    sentEdits.current.delete(queueRefusal.localId);
  }, [queueRefusal, chatId, pushError]);

  const handleEditQueued = useCallback(
    (entry: ChatEventEntry, text: string): void => {
      const localId = entry.localId!;
      setQueuedEdit(null);
      // An edit to nothing on a message with nothing attached is a remove.
      if (text.length === 0 && !(entry.attachments && entry.attachments.length > 0)) {
        handleUnqueue(localId);
        return;
      }
      if (!ws) {
        pushError(errorCopy.title('notConnected'));
        return;
      }
      try {
        sentEdits.current.set(localId, text);
        ws.send({ type: 'chat.edit_queued_request', chatId, localId, message: text });
      } catch (err) {
        pushError(errorCopy.failed('edit'), { detail: (err as Error).message });
      }
    },
    [ws, chatId, pushError, handleUnqueue],
  );

  const handleRetryDelivery = useCallback(
    (localId: string): void => {
      deliveryTracker.retry(chatId, localId);
    },
    [chatId],
  );

  // A stopped turn was already seen by the agent, so Continue sends a fresh
  // nudge rather than the same text twice (spec/14 § Running-turn controls).
  const handleContinueTurn = useCallback((): void => {
    if (!ws) {
      pushError(errorCopy.title('notConnected'));
      return;
    }
    sendMessage(chatId, CONTINUE_TEXT, [], { send: (e) => ws.send(e) });
  }, [ws, chatId, pushError]);

  // Continue on an interrupted chat is its own request: the host decides how the turn carries on.
  const handleContinueInterrupted = useCallback((): void => {
    if (!ws) {
      pushError(errorCopy.title('notConnected'));
      return;
    }
    ws.send({ type: 'chat.continue_request', chatId });
  }, [ws, chatId, pushError]);

  return {
    handlePermission,
    handleApproveAllPending,
    pendingApprovalCount,
    handleQuestionAnswer,
    handleQuestionAnswerAndSnooze,
    handleQuestionCancel,
    handleQuestionActivity,
    handleUnqueue,
    promoteHover,
    setPromoteHover,
    handlePromote,
    queuedEdit,
    handleQueuedDraft,
    handleEditQueued,
    handleRetryDelivery,
    handleContinueTurn,
    handleContinueInterrupted,
  };
}
