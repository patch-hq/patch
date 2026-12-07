import { useCallback, useMemo, useState } from 'react';
import { errorCopy, modelHasCapability, type AttachmentRef } from '@patch/wire';
import { api } from '../api/rest.js';
import type { PatchWs } from '../api/ws.js';
import { branchPointsOf } from '../lib/branchPoints.js';
import { deliveryTracker } from '../lib/deliveryTracker.js';
import type { OutgoingFile } from '../lib/sendQueue.js';
import { useChatStore, type ChatEventEntry } from '../stores/chatStore.js';
import { awaitForkAck } from '../stores/forkAck.js';
import { useToolsStore } from '../stores/toolsStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { buildTrackNav, placeTrackNav, type TrackNav } from './timeline/trackNav.js';

/** What the user does to settled turns: fork, edit, retry, switch track (spec/04 § Branching). */
export function useTurnActions(
  chatId: string,
  ws: PatchWs | null,
  timeline: readonly ChatEventEntry[],
  model: string | null | undefined,
  editedToBranchRef: { current: string | null },
) {
  const pushError = useUiStore((s) => s.pushError);
  const clearTimeline = useChatStore((s) => s.clearTimeline);
  const branchGraph = useChatStore((s) => s.branchGraphs[chatId]);

  // One stable TrackNav per fork point, rebuilt only when the graph changes.
  const baseTrackNav = useMemo(
    () =>
      branchGraph
        ? buildTrackNav(branchGraph.branches, branchGraph.activeBranchId)
        : new Map<number, TrackNav>(),
    [branchGraph],
  );
  const trackNav = useMemo(
    () =>
      branchGraph
        ? placeTrackNav(baseTrackNav, branchGraph.branches, branchGraph.activeBranchId, timeline)
        : baseTrackNav,
    [baseTrackNav, branchGraph, timeline],
  );
  // Edit and side thread are offered only where a fork would succeed.
  const branchPoints = useMemo(() => branchPointsOf(timeline, model), [timeline, model]);

  const handleFork = useCallback(
    async (seq: number, message: string, files: OutgoingFile[] = []): Promise<boolean> => {
      if (!ws) {
        pushError(errorCopy.title('notConnected'));
        return false;
      }
      if (message.length === 0 && files.length === 0) {
        pushError(errorCopy.title('textNeeded'), { detail: 'Add text or an attachment' });
        return false;
      }
      // The replacement turn's files go up first; a failed upload leaves the edit open.
      const refs: AttachmentRef[] = [];
      try {
        for (const a of files) {
          const ref =
            a.ref ??
            (a.refPromise
              ? await a.refPromise
              : a.file
                ? (await api.uploadAttachment(chatId, a.file)).ref
                : undefined);
          if (!ref) throw new Error(`${a.name} has nothing to upload`);
          refs.push({ id: ref.id, name: ref.name, mimeType: ref.mimeType, kind: ref.kind });
        }
      } catch (err) {
        pushError(errorCopy.failed('upload'), { detail: (err as Error).message });
        return false;
      }
      const disabledTools = useToolsStore.getState().disabledFor(chatId);
      try {
        ws.send({
          type: 'chat.fork_request',
          chatId,
          seq,
          message,
          localId: `fork-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          ...(refs.length > 0 ? { attachments: refs } : {}),
          ...(disabledTools.length > 0 ? { disabledTools } : {}),
        });
      } catch (err) {
        pushError(errorCopy.failed('edit'), { detail: (err as Error).message });
        return false;
      }
      awaitForkAck(chatId, seq, (branchId) => {
        editedToBranchRef.current = branchId;
      }).catch((err: unknown) =>
        pushError(errorCopy.failed('edit'), { detail: (err as Error).message }),
      );
      return true;
    },
    [ws, chatId, pushError, editedToBranchRef],
  );

  // A failed turn's localId is used up (the host dedups a repeat), so retrying
  // it is a new turn with the same text, unlike retry-delivery of one that never landed.
  const handleRetryTurn = useCallback(
    (clicked: ChatEventEntry): void => {
      if (!ws) {
        pushError(errorCopy.title('notConnected'));
        return;
      }
      // Retrying an assistant reply re-runs the user turn it answered.
      let entry = clicked;
      if (clicked.role === 'assistant') {
        const tl = useChatStore.getState().timelines[chatId] ?? [];
        const at = tl.findIndex((e) => e === clicked || e.seq === clicked.seq);
        const prior = tl
          .slice(0, at < 0 ? 0 : at)
          .reverse()
          .find(
            (e) =>
              e.kind === 'message' &&
              e.role === 'user' &&
              !e.goalTrigger &&
              !e.hookTrigger &&
              !e.jobTrigger &&
              e.origin !== 'machine' &&
              (e.content ?? '').length > 0,
          );
        if (!prior) {
          pushError(errorCopy.title('noEarlierMessage'));
          return;
        }
        entry = prior;
      }
      // A settled turn is already in the agent's session; where the provider can
      // branch, fork at it so the new track replaces the turn instead of repeating it.
      if (
        !entry.turnFailed &&
        modelHasCapability(useChatStore.getState().chats[chatId]?.model ?? null, 'editAtMessage')
      ) {
        void handleFork(
          entry.seq,
          entry.content ?? '',
          (entry.attachments ?? []).map((ref) => ({ name: ref.name, kind: ref.kind, ref })),
        );
        return;
      }
      const localId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      // Retry in place (spec/12): the retry names the turn it re-runs and the
      // host folds the result into that bubble as another attempt.
      const disabledTools = useToolsStore.getState().disabledFor(chatId);
      deliveryTracker.submit(
        chatId,
        entry.content ?? '',
        localId,
        entry.attachments,
        (e) => ws.send(e),
        disabledTools,
        entry.seq,
      );
    },
    [ws, chatId, pushError, handleFork],
  );

  // The settled user turn being edited in the main composer; `n` re-seeds the
  // composer when the same turn is edited again.
  const [turnEdit, setTurnEdit] = useState<{ seq: number; text: string; n: number } | null>(null);
  const handleEditTurn = useCallback((seq: number, text: string): void => {
    setTurnEdit((cur) => ({ seq, text, n: (cur?.n ?? 0) + 1 }));
  }, []);
  const endTurnEdit = useCallback((): void => setTurnEdit(null), []);

  const handleSwitchTrack = useCallback(
    (branchId: string): void => {
      if (!ws) {
        pushError(errorCopy.title('notConnected'));
        return;
      }
      // A different track is a different conversation: drop this one and let
      // the host's replay of the new track repopulate it, in order on the socket.
      clearTimeline(chatId);
      try {
        ws.send({ type: 'chat.branch_switch_request', chatId, branchId });
        // force: the cleared timeline recomputes the cursor the first load cached.
        ws.requestHistory(chatId, { force: true });
      } catch (err) {
        pushError(errorCopy.failed('switch track'), { detail: (err as Error).message });
      }
    },
    [ws, chatId, pushError, clearTimeline],
  );

  return {
    trackNav,
    branchPoints,
    handleFork,
    handleRetryTurn,
    turnEdit,
    handleEditTurn,
    endTurnEdit,
    handleSwitchTrack,
  };
}
