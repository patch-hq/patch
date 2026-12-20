// Owns a chat's transcript and status: the stream that commits to the chat store, the history exchange, the
// chats this phone follows, and the offline copy of what it held. Until the chat store moves into @patch/client
// this stays here.

import { CHAT_STREAM_TYPES, createSignal, type Connection } from '@patch/client';
import {
  FEED_CATCH_UP_REQUEST_ID,
  FEED_LAST_SCREEN_REQUEST_ID,
  errorCopy,
  type WireEvent,
} from '@patch/wire';
import { AppState } from 'react-native';
import { growChatWindow } from '../lib/chatWindow';
import { observeDelivery } from '../lib/outbox';
import { permissionDeliveryTracker } from '../lib/permissionDeliveryTracker';
import { noteCrumb } from '../lib/stallWatchdog';
import {
  dropTranscript,
  heldChatIds,
  saveEvents,
  saveResolution,
  type HeldTranscript,
} from '../lib/transcriptCache';
import { lastCommitTiming, useChatStore } from '../stores/chatStore';
import { roster, subscribe } from '../stores/rosterIndex';
import { useUiStore } from '../stores/uiStore';

/** A host refused an action that has no chat of its own to land on (`pending-spawn`). */
export const hostRefused = createSignal<void>();

const chats = () => useChatStore.getState();

/** A commit this slow is named in a stall report as the thing that ran last. */
const SLOW_COMMIT_MS = 100;

const decisionOf = (
  e: Extract<WireEvent, { type: 'chat.permission_response' }>,
): 'approve' | 'deny' => (e.decision === 'deny' || e.approve === false ? 'deny' : 'approve');

function groupByChat(events: readonly WireEvent[]): Map<string, unknown[]> {
  const byChat = new Map<string, unknown[]>();
  for (const event of events) {
    const chatId = (event as { chatId?: unknown }).chatId;
    if (typeof chatId !== 'string') continue;
    const list = byChat.get(chatId);
    if (list) list.push(event);
    else byChat.set(chatId, [event]);
  }
  return byChat;
}

/** A host's answer carries no seq, so `saveEvents` skips it: this covers the echo of one given elsewhere (spoken, or another surface). */
function saveResolutions(events: readonly WireEvent[]): void {
  for (const event of events) {
    if (event.type !== 'chat.permission_response' || event.chatId === undefined) continue;
    saveResolution(event.chatId, event.requestId, decisionOf(event), event.answers);
  }
}

export function registerChatEvents(conn: Connection): void {
  const noteCuts = (cuts: ReadonlyMap<string, number>): void => {
    for (const [chatId, droppedBelow] of cuts) conn.history.trimmed(chatId, droppedBelow);
  };
  let cuts: ReadonlyMap<string, number> = new Map();

  conn.ownStream(
    [...CHAT_STREAM_TYPES, 'chat.permission_response', 'chat.permission_expiry_update'],
    {
      observe(event) {
        if (event.type === 'chat.error') {
          if (typeof event.chatId === 'string') chats().setReplaying(event.chatId, false);
          // A refusal addressed to no chat would otherwise sit in a chat no surface shows.
          if (event.chatId === 'pending-spawn') {
            const refused = errorCopy.fromCode(
              { code: event.error.code, message: event.error.message },
              'host',
            );
            useUiStore.getState().pushError(refused.title, { detail: refused.detail });
            hostRefused.emit();
          }
        }
        observeDelivery(event);
        // Delivered, whatever the outcome, including a request the host itself denied as expired.
        if (event.type === 'chat.permission_response')
          permissionDeliveryTracker.ack(event.requestId);
      },
      apply(batch) {
        const began = Date.now();
        cuts = chats().applyEvents(batch);
        const took = Date.now() - began;
        if (took >= SLOW_COMMIT_MS)
          noteCrumb(
            `store commit ${batch.length} events ${took}ms (fold ${lastCommitTiming.foldMs} set ${lastCommitTiming.setMs})`,
          );
      },
      // Keep what was just drawn, so reopening this chat, or coming back after Android has killed the app, paints from the phone.
      afterApply(batch) {
        noteCuts(cuts);
        for (const [chatId, events] of groupByChat(batch))
          saveEvents(chatId, events, conn.history.span(chatId));
        saveResolutions(batch);
      },
    },
  );

  conn.bindHistory({
    asked: (chatId) => chats().setReplaying(chatId, true),
    received(event, held) {
      const { chatId, requestId, entries } = event;
      // The reader asked for older entries: the window widens to hold them.
      if (held) {
        const older = entries.filter(
          (e) => ((e as { seq?: number }).seq ?? held.first) < held.first,
        );
        growChatWindow(chatId, older.length);
      }
      // A followed chat nobody has open goes to the offline copy; one on screen, already in the store, or asked for by this phone goes to the store as well.
      const store = chats();
      const shown =
        (requestId !== FEED_LAST_SCREEN_REQUEST_ID && requestId !== FEED_CATCH_UP_REQUEST_ID) ||
        store.activeChatId === chatId ||
        (store.timelines[chatId]?.length ?? 0) > 0;
      if (shown) return 'show';
      for (const [id, events] of groupByChat(entries as WireEvent[])) {
        saveEvents(id, events, conn.history.span(id));
        store.noteTranscriptHead(id, events);
      }
      saveResolutions(entries as WireEvent[]);
      return 'cache';
    },
    settled(event) {
      chats().setReplaying(event.chatId, false);
      if (event.turnEnds?.length) chats().noteHistoryTurnEnds(event.chatId, event.turnEnds);
    },
    reset(chatId) {
      dropTranscript(chatId);
      chats().clearTimeline(chatId);
    },
  });

  conn.onLink({ closed: (info) => info.current && chats().clearReplaying() });
}

/** Paint what the phone cached for a chat and record the span it covers. */
export function restoreFromCache(conn: Connection, chatId: string, held: HeldTranscript): void {
  const cuts = chats().applyEvents(held.events as WireEvent[]);
  conn.history.restore(chatId, held.span);
  for (const [id, droppedBelow] of cuts) conn.history.trimmed(id, droppedBelow);
}

/** The chats this phone follows: the chat on screen, the most recent on the list, and every chat it holds a transcript of. Cheap: it reads no transcript. */
export function registerPhoneFollow(conn: Connection): void {
  conn.follow(() => {
    const { chats: rows, timelines, activeChatId } = chats();
    const ids = new Set<string>();
    if (activeChatId !== null) ids.add(activeChatId);
    for (const chatId of roster.recent()) ids.add(chatId);
    for (const chatId of heldChatIds()) if (rows[chatId] !== undefined) ids.add(chatId);
    for (const [chatId, timeline] of Object.entries(timelines)) {
      if (timeline.length > 0 && rows[chatId] !== undefined) ids.add(chatId);
    }
    return ids;
  });
  // The chat on screen, announced again at every greeting: the server's record starts afresh on each socket.
  conn.focus(() => (AppState.currentState === 'active' ? chats().activeChatId : null));

  let stopWatching: (() => void) | null = null;
  conn.onLink({
    started() {
      const unsubChats = useChatStore.subscribe((now, prev) => {
        if (now.activeChatId !== prev.activeChatId || now.timelines !== prev.timelines)
          conn.followChanged();
      });
      const unsubRecent = subscribe('recent', () => conn.followChanged());
      stopWatching = () => {
        unsubChats();
        unsubRecent();
      };
    },
    stopped() {
      stopWatching?.();
      stopWatching = null;
    },
  });
}
