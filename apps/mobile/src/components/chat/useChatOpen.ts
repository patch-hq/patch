import React from 'react';
import type { ChatRow } from '../../stores/types';
import { AppState } from 'react-native';
import { api } from '../../api/rest';
import { backRecord, errorCopy } from '@patch/wire';
import { dismissChatNotifications } from '../../lib/chatNotifications';
import { loadTranscript, setBranch } from '../../lib/transcriptCache';
import { getWs } from '../../api/ws';
import { restoreFromCache } from '../../connection/chatEvents';
import { useMarkOpenChatRead } from '../../lib/readMark';
import { useChatStore } from '../../stores/chatStore';
import { useUiStore } from '../../stores/uiStore';

/** Everything that happens because a chat is open: snooze-back, active chat, focus report, history. */
export function useChatOpen(chatId: string, row: ChatRow | undefined): void {
  useMarkOpenChatRead(chatId);
  // spec/04 § Snooze → Back: opening a chat that came back from a snooze clears the Back state for its whole
  // set. The host does the clearing; this only says the chat was opened.
  const backSetId = row ? (backRecord(row.snoozeRecords)?.setId ?? null) : null;
  React.useEffect(() => {
    if (backSetId === null) return;
    api.clearSnoozeBack(chatId).catch((e: Error) => {
      useUiStore.getState().pushError(errorCopy.failed('clear snooze'), { detail: e });
    });
  }, [chatId, backSetId]);

  React.useEffect(() => {
    useChatStore.getState().setActiveChat(chatId);
    // Reading the chat clears its notifications: on open, and when the app returns to the foreground.
    const clear = () =>
      void dismissChatNotifications(chatId).catch((e) =>
        console.error('dismissChatNotifications failed', e),
      );
    clear();
    // spec/09 § `### push` — tell the server which chat is in front, so a notification for any OTHER chat
    // still reaches the user. Only while foregrounded.
    const reportFocus = (open: boolean) =>
      getWs().safeSend({ type: 'chat.focus_change', chatId: open ? chatId : null });
    if (AppState.currentState === 'active') reportFocus(true);
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') clear();
      reportFocus(s === 'active');
    });
    return () => {
      sub.remove();
      reportFocus(false);
      useChatStore.getState().setActiveChat(null);
    };
  }, [chatId]);

  // spec/15 § Batch view — opening a chat anywhere counts; the server no-ops unless `chatId` is in the
  // running batch. Best-effort.
  React.useEffect(() => {
    void api.markBatchOpened(chatId).catch(() => undefined);
  }, [chatId]);

  // Detail-level events only reach surfaces that have asked for history (ws-hub DETAIL_LEVEL_EVENT_TYPES), so
  // ask on open or a chat opened later misses live permission prompts and tool calls. On a cold start the
  // socket is not up and the ask is dropped; `setActiveChat` covers it (src/api/ws.ts).
  // The phone's own copy is painted first (spec/15 § Instant open); the ledger then asks only for what it lacks.
  const cachedBranch = React.useRef<string | null>(null);
  React.useEffect(() => {
    const cached = loadTranscript(chatId);
    if (cached) {
      cachedBranch.current = cached.branchId;
      restoreFromCache(getWs(), chatId, cached);
      // Answers to cached questions carry no seq, so they are not among
      // the events: re-apply them or the cards come back open and blank.
      for (const [requestId, steps] of Object.entries(cached.resolutions)) {
        for (const step of steps) {
          useChatStore
            .getState()
            .resolvePermission(chatId, requestId, step.decision, step.answers, { fromCache: true });
        }
      }
    }
    getWs().requestHistory(chatId);
  }, [chatId]);

  // The server's record says which track the chat is on. A fork, edit or branch switch makes everything
  // painted from the cache the WRONG track: drop it and refetch, never merge.
  const activeBranchId = useChatStore((s) => s.branchGraphs?.[chatId]?.activeBranchId ?? null);
  React.useEffect(() => {
    if (activeBranchId === null) return;
    const stale = cachedBranch.current;
    if (stale !== null && stale !== activeBranchId) {
      cachedBranch.current = null;
      getWs().restartHistory(chatId);
      return;
    }
    cachedBranch.current = activeBranchId;
    setBranch(chatId, activeBranchId);
  }, [chatId, activeBranchId]);
}
