import React from 'react';
import { useActiveChatStore } from '../../stores/activeChatStore';
import { type ChatRow, openChat, useChatStore } from '@patch/client';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { api } from '../../api/rest';
import { backRecord, errorCopy } from '@patch/wire';
import { dismissChatNotifications } from '../../lib/chatNotifications';
import { setBranch } from '../../lib/transcriptCache';
import { getWs } from '../../api/ws';
import { useMarkOpenChatRead } from '../../lib/readMark';
import { useUiStore } from '../../stores/uiStore';

/**
 * Everything that happens because a chat is open: snooze-back, active chat, focus report, history. A chat
 * behind one of its files is open but not in front: it is not being read, so it is not the active chat, is not
 * reported as focused and marks nothing read.
 */
export function useChatOpen(chatId: string, row: ChatRow | undefined, inFront: boolean): void {
  useMarkOpenChatRead(chatId, inFront);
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
    if (!inFront) return;
    useActiveChatStore.getState().setActiveChat(chatId);
    // Reading the chat clears its notifications: on open, and when the app returns to the foreground.
    const clear = () =>
      void dismissChatNotifications(chatId).catch((e) =>
        console.error('dismissChatNotifications failed', e),
      );
    clear();
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') clear();
    });
    return () => {
      sub.remove();
      useActiveChatStore.getState().setActiveChat(null);
    };
  }, [chatId, inFront]);

  // spec/09 § `### push` — tell the server which chat is in front, so a notification for any OTHER chat
  // still reaches the user and a chat's needs-you reminders stop once it is opened. Only while this screen is
  // focused, its chat tab showing and the app foregrounded: a screen pushed over the chat (a Pad) or a file
  // tab in front of it is not the chat open.
  useFocusEffect(
    React.useCallback(() => {
      if (!inFront) return;
      const reportFocus = (open: boolean) =>
        getWs().safeSend({ type: 'chat.focus_change', chatId: open ? chatId : null });
      if (AppState.currentState === 'active') reportFocus(true);
      const sub = AppState.addEventListener('change', (s) => reportFocus(s === 'active'));
      return () => {
        sub.remove();
        reportFocus(false);
      };
    }, [chatId, inFront]),
  );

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
    void openChat(getWs(), chatId).then((branchId) => {
      cachedBranch.current = branchId;
    });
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
