import React from 'react';
import type { ChatRow } from '../../stores/types';
import { AppState } from 'react-native';
import { api } from '../../api/rest';
import { backRecord, errorCopy } from '@patch/wire';
import { dismissChatNotifications } from '../../lib/chatNotifications';
import { dropTranscript, loadTranscript, setBranch } from '../../lib/transcriptCache';
import { getWs } from '../../api/ws';
import { useChatStore } from '../../stores/chatStore';
import { useUiStore } from '../../stores/uiStore';

// Waits before re-asking for the transcript of an opened chat that is still empty.
const EMPTY_RETRY_DELAYS_MS = [3000, 9000, 27000];

/** Everything that happens because a chat is open: snooze-back, active chat, focus report, history. */
export function useChatOpen(chatId: string, row: ChatRow | undefined): void {
  // spec/04 § Snooze → Back: opening a chat that came back from a snooze clears the Back state for its whole
  // set. The host does the clearing; this only says the chat was opened.
  const backSetId = row ? (backRecord(row.snoozeRecords)?.setId ?? null) : null;
  React.useEffect(() => {
    if (backSetId === null) return;
    api.clearSnoozeBack(chatId).catch((e: Error) => {
      useUiStore.getState().pushError(errorCopy.failed('clear snooze'), { detail: e.message });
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
  // The phone's own copy is painted first (spec/15 § Instant open); `requestHistory` derives its cursor from the timeline.
  const cachedBranch = React.useRef<string | null>(null);
  React.useEffect(() => {
    if ((useChatStore.getState().timelines[chatId]?.length ?? 0) === 0) {
      const cached = loadTranscript(chatId);
      if (cached && cached.events.length > 0) {
        cachedBranch.current = cached.branchId;
        useChatStore.getState().applyEvents(cached.events as never[]);
        // Answers to cached questions carry no seq, so they are not among
        // the events: re-apply them or the cards come back open and blank.
        for (const [requestId, steps] of Object.entries(cached.resolutions)) {
          for (const step of steps) {
            useChatStore
              .getState()
              .resolvePermission(chatId, requestId, step.decision, step.answers, {
                fromCache: true,
              });
          }
        }
      }
    }
    getWs().requestHistory(chatId);
  }, [chatId]);

  // A replay lost around a host restart is not reported, and the same-cursor guard in `requestHistory` would
  // swallow every later ask. While an opened chat is still empty, ask again with backoff.
  const timelineEmpty = useChatStore((s) => (s.timelines[chatId]?.length ?? 0) === 0);
  React.useEffect(() => {
    if (!timelineEmpty) return;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = (): void => {
      if (attempt >= EMPTY_RETRY_DELAYS_MS.length) return;
      timer = setTimeout(() => {
        console.warn(
          `[patch] chat ${chatId} still empty after open — asking for its transcript again`,
        );
        getWs().requestHistory(chatId, { force: true });
        attempt += 1;
        schedule();
      }, EMPTY_RETRY_DELAYS_MS[attempt]);
    };
    schedule();
    return () => clearTimeout(timer);
  }, [chatId, timelineEmpty]);

  // The server's record says which track the chat is on. A fork, edit or branch switch makes everything
  // painted from the cache the WRONG track: drop it and refetch, never merge.
  const activeBranchId = useChatStore((s) => s.branchGraphs?.[chatId]?.activeBranchId ?? null);
  React.useEffect(() => {
    if (activeBranchId === null) return;
    const stale = cachedBranch.current;
    if (stale !== null && stale !== activeBranchId) {
      cachedBranch.current = null;
      dropTranscript(chatId);
      useChatStore.getState().clearTimeline(chatId);
      getWs().requestHistory(chatId, { force: true });
      return;
    }
    cachedBranch.current = activeBranchId;
    setBranch(chatId, activeBranchId);
  }, [chatId, activeBranchId]);
}
