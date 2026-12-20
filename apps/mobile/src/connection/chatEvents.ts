// What this phone adds to the shared chat stream: delivery observation, the stall breadcrumb for a slow
// commit, and which chats it follows.

import { followChats, registerChatStream, useChatStore, type Connection } from '@patch/client';
import { AppState } from 'react-native';
import { observeDelivery } from '../lib/outbox';
import { permissionDeliveryTracker } from '../lib/permissionDeliveryTracker';
import { noteCrumb } from '../lib/stallWatchdog';
import { heldChatIds } from '../lib/transcriptCache';
import { roster, subscribe } from '../stores/rosterIndex';
import { useActiveChatStore } from '../stores/activeChatStore';

/** A commit this slow is named in a stall report as the thing that ran last. */
const SLOW_COMMIT_MS = 100;

export function registerChatEvents(conn: Connection): void {
  registerChatStream(conn, {
    observe: observeDelivery,
    answered: (event) => permissionDeliveryTracker.ack(event.requestId),
    committed(batch, ms) {
      if (ms >= SLOW_COMMIT_MS) noteCrumb(`store commit ${batch.length} events ${ms}ms`);
    },
  });
}

/** The chats this phone follows: the chat on screen, the most recent on the list, and every chat it holds a transcript of. Cheap: it reads no transcript. */
export function registerPhoneFollow(conn: Connection): void {
  followChats(conn, {
    following() {
      const { chats: rows } = useChatStore.getState();
      const { activeChatId } = useActiveChatStore.getState();
      const ids = new Set<string>(activeChatId === null ? [] : [activeChatId]);
      for (const chatId of roster.recent()) ids.add(chatId);
      for (const chatId of heldChatIds()) if (rows[chatId] !== undefined) ids.add(chatId);
      return ids;
    },
    // The chat on screen, announced again at every greeting: the server's record starts afresh on each socket.
    focused: () =>
      AppState.currentState === 'active' ? useActiveChatStore.getState().activeChatId : null,
    watch(notify) {
      const stopActive = useActiveChatStore.subscribe((now, prev) => {
        if (now.activeChatId !== prev.activeChatId) notify();
      });
      const stopRecent = subscribe('recent', notify);
      return () => {
        stopActive();
        stopRecent();
      };
    },
  });
}
