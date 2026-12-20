// What this browser adds to the shared chat stream: the arrivals it follows, the speech-setup offer,
// the voice banner for a question, and the answer to one given elsewhere.

import {
  followChats,
  registerChatStream,
  rowsMoved,
  useChatStore,
  type Connection,
} from '@patch/client';
import { focusedChatId, visibleChatIds } from '../model/select.js';
import { lateAnswerMessage } from '../lib/lateAnswer.js';
import { observeDelivery, sendMessage } from '../lib/outbox.js';
import { permissionDeliveryTracker } from '../lib/permissionDeliveryTracker.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useSpeechSetupStore } from '../stores/speechSetupStore.js';
import { useVoiceStore } from '../stores/voiceStore.js';
import { observeChatState, observePermissionRequest } from './permissionEvents.js';

/** How many chats that came into the list live a surface follows besides those it holds. */
export const FEED_RECENT_CHATS = 30;

/** Raised when the chat index must be reloaded from the server (a `feed.reset`). */
export const CHAT_INDEX_STALE_EVENT = 'patch:chat-index-stale';

const chats = () => useChatStore.getState();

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

  registerChatStream(conn, {
    observe(event) {
      switch (event.type) {
        case 'chat.error':
          // A meeting refused because the host has no speech set up is not a failed turn: offer the two routes instead.
          if (event.error.code === 'speech_not_set_up') {
            useSpeechSetupStore.getState().open({
              chatId: event.chatId,
              hostId: chats().chats[event.chatId]?.hostId ?? '',
            });
            return false;
          }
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
    answered(event, decision) {
      permissionDeliveryTracker.ack(event.requestId);
      // An answer sent after the question had expired resolved optimistically and was then denied by the host: deliver it as an ordinary message.
      if (decision === 'deny') {
        const card = chats().timelines[event.chatId!]?.find(
          (e) => e.kind === 'permission' && e.requestId === event.requestId,
        );
        const late = card ? lateAnswerMessage(card) : null;
        if (late !== null) void sendMessage(event.chatId!, late, []);
      }
      if (useVoiceStore.getState().permission?.requestId === event.requestId)
        useVoiceStore.getState().setPermission(null);
    },
  });

  // The open chat (followed before the roster lists it, on a deep link) and the arrivals that are still active.
  followChats(conn, {
    following() {
      const ids = new Set(visibleChatIds(useLayoutStore.getState()));
      for (const chatId of arrived) if (chats().chats[chatId]?.status === 'active') ids.add(chatId);
      return ids;
    },
    focused: () => focusedChatId(useLayoutStore.getState()),
    watch(notify) {
      const stopRows = rowsMoved.subscribe(notify);
      const stopLayout = useLayoutStore.subscribe((now, prev) => {
        if (now.root !== prev.root || now.focusedGroupId !== prev.focusedGroupId) notify();
      });
      return () => {
        stopRows();
        stopLayout();
      };
    },
  });

  conn.onLink({
    feedReset: () => window.dispatchEvent(new Event(CHAT_INDEX_STALE_EVENT)),
    closed: (info) => {
      if (info.current) arrived.clear();
    },
  });
}
