import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CONTINUE_TEXT, errorCopy, queueRefusedCopy } from '@patch/wire';
import {
  type ChatEventEntry,
  type Connection,
  editQueuedMessage,
  isLocalIdSettled,
  changeNow,
  promoteMessage,
  takeSentEdit,
  unqueueMessage,
  useChatStore,
  useComposerDraftStore,
} from '@patch/client';
import { sendMessage } from '../lib/outbox.js';
import { useUiStore } from '../stores/uiStore.js';
import { isSweepablePermission, type ApprovalSweep } from './timeline/timelineShared.js';

/**
 * What the user does to the open chat's pending things: answer permission and
 * question cards, and manage queued messages. Every handler keeps its identity
 * across renders — the memoised transcript rows depend on it.
 */
export function useChatActions(
  chatId: string,
  ws: Connection | null,
  timeline: readonly ChatEventEntry[],
) {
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
        changeNow(
          'chat.answer',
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
        );
        // Optimistic: badge and waiting-pill drop now; `answers` ride along so a
        // resolved question card still shows its picks after a remount.
        resolvePermission(chatId, requestId, approve ? 'approve' : 'deny', answers);
      } catch (err) {
        pushError(errorCopy.failed('permission'), { detail: err as Error });
      }
    },
    [ws, chatId, pushError, resolvePermission],
  );

  const [read, setRead] = useState<ReadonlySet<string>>(new Set());
  const readRef = useRef(read);
  readRef.current = read;
  const onRead = useCallback(
    (requestId: string) =>
      setRead((held) => (held.has(requestId) ? held : new Set(held).add(requestId))),
    [],
  );

  // A one-off sweep of what is outstanding now. Question cards, sensitive actions and
  // what nobody has read to its end are skipped: no blanket approval can honestly
  // answer them.
  const handleApproveAllPending = useCallback((): void => {
    timelineRef.current
      .filter((e) => isSweepablePermission(e, readRef.current))
      .forEach((e) => handlePermission(e.requestId as string, true));
  }, [handlePermission]);

  // Approve-all only earns its place with more than one request to sweep.
  const approvalSweep = useMemo<ApprovalSweep>(
    () => ({ count: timeline.filter((e) => isSweepablePermission(e, read)).length, onRead }),
    [timeline, read, onRead],
  );

  const handleQuestionAnswer = useCallback(
    (requestId: string, answers: Record<string, string>): void => {
      handlePermission(requestId, true, answers);
    },
    [handlePermission],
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

  const handleUnqueue = useCallback((localId: string) => unqueueMessage(chatId, localId), [chatId]);
  const handlePromote = useCallback((localId: string) => promoteMessage(chatId, localId), [chatId]);

  // The queued message whose ↑ is hovered or focused: it and every one above it
  // are what Send now would send.
  const [promoteHover, setPromoteHover] = useState<string | null>(null);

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

  const queueRefusal = useChatStore((s) => s.queueRefusal);
  const seenRefusal = useRef(queueRefusal?.nonce ?? 0);
  useEffect(() => {
    if (!queueRefusal || queueRefusal.nonce === seenRefusal.current) return;
    seenRefusal.current = queueRefusal.nonce;
    if (queueRefusal.chatId !== chatId) return;
    const refused = queueRefusedCopy(queueRefusal.action, queueRefusal.reason);
    pushError(refused.title, { detail: refused.detail });
    if (queueRefusal.action === 'edit') {
      const text = takeSentEdit(queueRefusal.localId);
      if (text !== undefined) useComposerDraftStore.getState().insertLine(chatId, text);
    } else takeSentEdit(queueRefusal.localId);
  }, [queueRefusal, chatId, pushError]);

  const handleEditQueued = useCallback(
    (entry: ChatEventEntry, text: string): void => {
      setQueuedEdit(null);
      editQueuedMessage(chatId, entry, text);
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
    void sendMessage(chatId, CONTINUE_TEXT);
  }, [ws, chatId, pushError]);

  return {
    handlePermission,
    handleApproveAllPending,
    approvalSweep,
    handleQuestionAnswer,
    handleQuestionCancel,
    handleQuestionActivity,
    handleUnqueue,
    promoteHover,
    setPromoteHover,
    handlePromote,
    queuedEdit,
    handleQueuedDraft,
    handleEditQueued,
    handleContinueTurn,
  };
}
