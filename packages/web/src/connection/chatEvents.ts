// Owns a chat's transcript and status: the stream that commits to the chat store, the history exchange,
// and the chats this surface follows. Until the chat store moves into @patch/client this stays here.

import { CHAT_STREAM_TYPES, createSignal, type Connection } from '@patch/client';
import { errorCopy, type WireEvent } from '@patch/wire';
import { focusedChatId, visibleChatIds } from '../model/select.js';
import { observeDelivery } from '../lib/outbox.js';
import { saveEvents } from '../lib/transcriptCache.js';
import { useChatStore } from '../stores/chatStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useSpeechSetupStore } from '../stores/speechSetupStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { observeChatState, observePermissionRequest } from './permissionEvents.js';

/** How many chats that came into the list live a surface follows besides those it holds. */
export const FEED_RECENT_CHATS = 30;

/** Raised when the chat index must be reloaded from the server (a `feed.reset`). */
export const CHAT_INDEX_STALE_EVENT = 'patch:chat-index-stale';

/** A host refused an action that has no chat of its own to land on (`pending-spawn`). */
export const hostRefused = createSignal<void>();

const chats = () => useChatStore.getState();

/** A host refusing an action that has no chat to land on would otherwise sit in a chat no surface shows. */
function surfaceHostRefusal(event: Extract<WireEvent, { type: 'chat.error' }>): void {
  const refused = errorCopy.fromCode(
    { code: event.error.code, message: event.error.message },
    'host',
  );
  useUiStore.getState().pushError(refused.title, { detail: refused.detail });
  hostRefused.emit();
}

export function registerChatEvents(conn: Connection): void {
  // Chats that came into the list live (new, or back from the archive elsewhere), newest last: followed while they stay active.
  const arrived = new Set<string>();
  const noteArrival = (chatId: string, status: string | undefined): void => {
    if (!conn.feedResumed || status !== 'active') return;
    if (chats().chats[chatId]?.status === 'active') return;
    arrived.delete(chatId);
    arrived.add(chatId);
    if (arrived.size > FEED_RECENT_CHATS) arrived.delete(arrived.values().next().value as string);
  };

  conn.ownStream(CHAT_STREAM_TYPES, {
    observe(event) {
      switch (event.type) {
        case 'chat.error':
          if (typeof event.chatId === 'string') chats().setReplaying(event.chatId, false);
          // A meeting refused because the host has no speech set up is not a failed turn: offer the two routes instead.
          if (event.error.code === 'speech_not_set_up') {
            useSpeechSetupStore.getState().open({
              chatId: event.chatId,
              hostId: chats().chats[event.chatId]?.hostId ?? '',
            });
            return false;
          }
          if (event.chatId === 'pending-spawn') surfaceHostRefusal(event);
          break;
        case 'chat.permission_request':
          observePermissionRequest(event);
          break;
        case 'chat.state':
          observeChatState(event);
          noteArrival(event.chatId, event.status);
          break;
        case 'chat.spawned':
          noteArrival(event.chatId, 'active');
          break;
      }
      observeDelivery(event);
    },
    apply: (batch) => chats().applyEvents(batch),
    // Keep what was drawn so reopening a chat paints from the device, only after the fold succeeded.
    afterApply(batch) {
      const byChat = new Map<string, unknown[]>();
      for (const event of batch) {
        const chatId = (event as { chatId?: unknown }).chatId;
        if (typeof chatId !== 'string') continue;
        const list = byChat.get(chatId);
        if (list) list.push(event);
        else byChat.set(chatId, [event]);
      }
      for (const [chatId, events] of byChat) {
        const span = conn.history.span(chatId);
        if (span) void saveEvents(chatId, events, span);
      }
    },
  });

  conn.bindHistory({
    asked(chatId) {
      // A history answer states what is still pending on the chat; clear first so a request resolved while away stops showing as open.
      chats().clearPendingPermissions(chatId);
      chats().setReplaying(chatId, true);
    },
    received: () => 'show',
    settled(event) {
      chats().setReplaying(event.chatId, false);
      if (event.turnEnds?.length) chats().noteHistoryTurnEnds(event.chatId, event.turnEnds);
    },
    reset: (chatId) => chats().clearTimeline(chatId),
  });

  // The open chat (followed before the roster lists it, on a deep link), every chat holding a transcript, and the arrivals that are still active.
  conn.follow(() => {
    const { chats: rows, timelines } = chats();
    const ids = new Set(visibleChatIds(useLayoutStore.getState()));
    for (const chatId of Object.keys(rows))
      if ((timelines[chatId]?.length ?? 0) > 0) ids.add(chatId);
    for (const chatId of arrived) if (rows[chatId]?.status === 'active') ids.add(chatId);
    return ids;
  });
  conn.focus(() => focusedChatId(useLayoutStore.getState()));

  let stopWatching: (() => void) | null = null;
  conn.onLink({
    started() {
      const unsubChats = useChatStore.subscribe((now, prev) => {
        if (now.chats !== prev.chats) conn.followChanged();
      });
      const unsubLayout = useLayoutStore.subscribe((now, prev) => {
        if (now.root !== prev.root || now.focusedGroupId !== prev.focusedGroupId)
          conn.followChanged();
      });
      stopWatching = () => {
        unsubChats();
        unsubLayout();
      };
    },
    feedReset: () => window.dispatchEvent(new Event(CHAT_INDEX_STALE_EVENT)),
    closed: (info) => {
      if (!info.current) return;
      arrived.clear();
      chats().clearReplaying();
    },
    stopped() {
      stopWatching?.();
      stopWatching = null;
    },
  });
}
