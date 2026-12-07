import { useEffect, useRef, type MutableRefObject } from 'react';
import { backRecord, errorCopy, type SnoozeRecord, type WireEvent } from '@patch/wire';
import { api } from '../api/rest.js';
import type { PatchWs } from '../api/ws.js';
import { useChatStore } from '../stores/chatStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { loadTranscript, dropTranscript, setBranch, trimCache } from '../lib/transcriptCache.js';

/**
 * What opening a chat does: claim it as the active one, tell the server it was
 * opened (snooze Back, batch mode) and load its transcript. Returns the ref an
 * edit uses to say "I moved the chat onto this branch myself".
 */
export function useChatOpen(
  chatId: string,
  ws: PatchWs | null,
  focused: boolean,
  snoozeRecords: readonly SnoozeRecord[] | undefined,
): { editedToBranchRef: MutableRefObject<string | null> } {
  const setActiveChat = useChatStore((s) => s.setActiveChat);
  const pushError = useUiStore((s) => s.pushError);
  const cachedBranch = useRef<string | null>(null);
  const editedToBranchRef = useRef<string | null>(null);
  const activeBranchId = useChatStore((s) => s.branchGraphs[chatId]?.activeBranchId ?? null);

  // Only the focused pane may claim the singular "chat you are looking at"
  // (sidebar highlight, notification suppression, voice focus-follow).
  useEffect(() => {
    if (!focused) return;
    setActiveChat(chatId);
    // A turn that finished while the tab was hidden shows its green dot; it
    // clears when the tab is visible again, which setActiveChat's mark-read does.
    const onVisibility = (): void => {
      if (!document.hidden) setActiveChat(chatId);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      setActiveChat(null);
    };
  }, [chatId, focused, setActiveChat]);

  // Opening a snoozed-back chat clears Back for its whole set (the host does it).
  const backSetId = backRecord(snoozeRecords)?.setId ?? null;
  useEffect(() => {
    if (!focused || backSetId === null) return;
    api.clearSnoozeBack(chatId).catch((err: unknown) => {
      pushError(errorCopy.failed('clear snooze'), { detail: (err as Error).message });
    });
  }, [chatId, focused, backSetId, pushError]);

  // Opening a chat anywhere counts towards ending a batch; the server no-ops for non-members.
  useEffect(() => {
    if (!focused) return;
    void api.markBatchOpened(chatId).catch(() => undefined);
  }, [chatId, focused]);

  // Paint the device's cached copy first (works offline), then ask only for
  // what is newer: requestHistory derives its cursor from the timeline.
  useEffect(() => {
    if (!ws) return;
    let cancelled = false;
    void (async () => {
      // A chat holding only error rows has no transcript: a failed turn's
      // error reaches every surface, so it can land before the chat is opened.
      if (!(useChatStore.getState().timelines[chatId] ?? []).some((e) => e.kind !== 'error')) {
        const cached = await loadTranscript(chatId);
        if (cancelled) return;
        if (cached && cached.events.length > 0) {
          cachedBranch.current = cached.branchId;
          useChatStore.getState().applyEvents(cached.events as WireEvent[]);
          // Answers to cached questions carry no seq: re-apply them or the cards come back blank.
          for (const r of cached.resolutions) {
            for (const step of r.steps) {
              useChatStore
                .getState()
                .resolvePermission(chatId, r.requestId, step.decision, step.answers, {
                  fromCache: true,
                });
            }
          }
        }
      }
      if (!cancelled) ws.requestHistory(chatId);
    })();
    void trimCache();
    return () => {
      cancelled = true;
    };
  }, [chatId, ws]);

  // The host's active branch says which track the chat is on. A cache painted
  // from another track is thrown away whole and refetched, never merged.
  useEffect(() => {
    if (!ws || activeBranchId === null) return;
    const stale = cachedBranch.current;
    if (stale !== null && stale !== activeBranchId) {
      console.warn(
        `[patch] cached transcript for ${chatId} is branch ${stale}, host says ${activeBranchId} — refetching`,
      );
      cachedBranch.current = null;
      void dropTranscript(chatId);
      // An edit made on this screen already trimmed the old track and is
      // streaming the new one in; replaying here would draw the edited message
      // above the turns before it. The cache is still dropped.
      if (editedToBranchRef.current === activeBranchId) {
        editedToBranchRef.current = null;
        cachedBranch.current = activeBranchId;
        void setBranch(chatId, activeBranchId);
        return;
      }
      useChatStore.getState().clearTimeline(chatId);
      ws.requestHistory(chatId, { force: true });
      return;
    }
    cachedBranch.current = activeBranchId;
    void setBranch(chatId, activeBranchId);
  }, [chatId, ws, activeBranchId]);

  return { editedToBranchRef };
}
