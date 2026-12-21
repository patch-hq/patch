import { attachmentFile } from '../lib/attachmentFile.js';
import { useCallback, useMemo, useState } from 'react';
import {
  buildTrackNav,
  errorCopy,
  placeTrackNav,
  switchTrack,
  type AttachmentRef,
  type TrackNav,
  branchPointsOf,
} from '@patch/wire';
import { api } from '../api/rest.js';
import { loggedOf } from '@patch/wire/rows';
import type { OutgoingFile } from '../lib/outgoingAttachments.js';
import { type ChatEventEntry, type Connection, useChatStore } from '@patch/client';
import { sendMessage } from '../lib/outbox.js';
import { awaitForkAck } from '../stores/forkAck.js';
import { useToolsStore } from '@patch/client';
import { useUiStore } from '../stores/uiStore.js';

/** What the user does to settled turns: fork, edit, retry, switch track (spec/04 § Branching). */
export function useTurnActions(
  chatId: string,
  ws: Connection | null,
  timeline: readonly ChatEventEntry[],
  model: string | null | undefined,
  editedToBranchRef: { current: string | null },
) {
  const pushError = useUiStore((s) => s.pushError);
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
        ? placeTrackNav(
            baseTrackNav,
            branchGraph.branches,
            branchGraph.activeBranchId,
            loggedOf(timeline),
          )
        : baseTrackNav,
    [baseTrackNav, branchGraph, timeline],
  );
  // Edit and side thread are offered only where a fork would succeed.
  const branchPoints = useMemo(() => branchPointsOf(loggedOf(timeline), model), [timeline, model]);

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
                ? (await api.uploadAttachment(chatId, attachmentFile(a.file))).ref
                : undefined);
          if (!ref) throw new Error(`${a.name} has nothing to upload`);
          refs.push({ id: ref.id, name: ref.name, mimeType: ref.mimeType, kind: ref.kind });
        }
      } catch (err) {
        pushError(errorCopy.failed('upload'), { detail: err as Error });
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
        pushError(errorCopy.failed('edit'), { detail: err as Error });
        return false;
      }
      awaitForkAck(chatId, seq, (branchId) => {
        editedToBranchRef.current = branchId;
      }).catch((err: unknown) => pushError(errorCopy.failed('edit'), { detail: err as Error }));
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
      // Retry in place (spec/12): the retry names the turn it re-runs, on the track it is on. The host
      // continues a turn its agent took, sends one it never took, and folds the result into that bubble.
      void sendMessage(
        chatId,
        clicked.content ?? '',
        (clicked.attachments ?? []).map((ref) => ({ name: ref.name, kind: ref.kind, ref })),
        { retryOfSeq: clicked.seq },
      );
    },
    [ws, chatId, pushError],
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
      try {
        switchTrack(ws, chatId, branchId);
      } catch (err) {
        pushError(errorCopy.failed('switch track'), { detail: err as Error });
      }
    },
    [ws, chatId, pushError],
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
