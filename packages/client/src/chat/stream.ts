import { errorCopy, type ChatHistoryEvent, type WireEvent } from '@patch/wire';
import { followRequests } from '../decisions/followRequests.js';
import { dropHeldAnswer } from '../permissions/answerRequest.js';
import { permissionEndOf } from '@patch/wire/rows';
import type { Connection } from '../connection/connection.js';
import { createSignal } from '../connection/signal.js';
import { connectionPlatform } from '../platform.js';
import { shownCards } from '../decisions/answer.js';
import { useDeckStore } from '../decisions/deck.js';
import { chatPlatform, keepTranscripts } from './persistence.js';
import { isResident, useChatStore } from './store.js';
import { CHAT_STREAM_TYPES } from './streamTypes.js';
import { growChatWindow } from './window.js';

/** A host refused an action that has no chat of its own to land on (`pending-spawn`). */
export const hostRefused = createSignal<void>();

type PermissionResponse = Extract<WireEvent, { type: 'chat.permission_response' }>;

/** What a surface adds to the shared chat stream. */
export interface ChatStreamSurface {
  /** First look at an event of the chat stream as it arrives; `false` keeps it out of the batch. */
  observe?(event: WireEvent): void | false;
  /** The host echoed the answer to a question, before the store resolves it. */
  answered?(event: PermissionResponse, decision: 'approve' | 'deny'): void;
  /** A batch was committed to the store, and took `ms`. */
  committed?(batch: readonly WireEvent[], ms: number): void;
  /** Whether the user has typed words in this chat's composer, which this surface keeps where only it can look. */
  composerHasWords(chatId: string): boolean;
}

/** The chats a surface follows, beyond those whose transcript it holds. */
export interface ChatFollow {
  following(): Iterable<string>;
  /** The chat in front of the user, or null. */
  focused(): string | null;
  /** Call `notify` when what `following` or `focused` would answer changes; returns how to stop. */
  watch(notify: () => void): () => void;
}

const chats = () => useChatStore.getState();

/** A refusal addressed to no chat would otherwise sit in a chat no surface shows. */
function surfaceHostRefusal(event: Extract<WireEvent, { type: 'chat.error' }>): void {
  const refused = errorCopy.fromCode(
    { code: event.error.code, message: event.error.message },
    'host',
  );
  connectionPlatform().report.error(refused.title, { detail: refused.detail });
  hostRefused.emit();
}

/** Owns a chat's transcript and status on the wire: the stream that commits to the chat store, the history exchange, and the answers to questions. */
export function registerChatStream(conn: Connection, surface: ChatStreamSurface): void {
  followRequests(surface.composerHasWords);
  let cuts: ReadonlyMap<string, number> = new Map();

  conn.ownStream(CHAT_STREAM_TYPES, {
    observe(event) {
      if (event.type === 'chat.error') {
        if (typeof event.chatId === 'string') {
          const asked = chats().replaying[event.chatId] === true;
          chats().setReplaying(event.chatId, false);
          if (asked) chats().noteHistoryFailed(event.chatId, event.error.message);
        }
        if (event.chatId === 'pending-spawn') surfaceHostRefusal(event);
      }
      return surface.observe?.(event);
    },
    apply(batch) {
      const began = Date.now();
      cuts = chats().applyEvents(batch);
      surface.committed?.(batch, Date.now() - began);
    },
    afterApply(batch) {
      for (const [chatId, droppedBelow] of cuts) conn.history.trimmed(chatId, droppedBelow);
      // The cards that stand are the host's word: the deck moves on from a card that has left.
      for (const chatId of new Set(
        batch.flatMap((e) => (e.type === 'chat.state' ? [e.chatId] : [])),
      ))
        useDeckStore
          .getState()
          .received(chatId, shownCards(chatId), surface.composerHasWords(chatId));
      keepTranscripts(batch, (chatId) => conn.history.span(chatId));
    },
  });

  // The echo of an answer given elsewhere (spoken, or another surface) edits the transcript already committed,
  // but the request that made the card may still be in the batch window.
  conn.own('chat.permission_response', (event) => {
    if (typeof event.chatId !== 'string') return;
    const decision = event.decision === 'deny' || event.approve === false ? 'deny' : 'approve';
    conn.flush();
    surface.answered?.(event, decision);
    chats().resolvePermission(event.chatId, event.requestId, decision, event.answers, {
      ended: permissionEndOf(event),
    });
    dropHeldAnswer(event.chatId, event.requestId);
  });

  // The host reset a still-outstanding question's deadline because a focus change named, or stopped naming, its chat.
  conn.own('chat.permission_expiry_update', (event) => {
    conn.flush();
    chats().updatePermissionExpiry(event.chatId, event.requestId, event.expiry);
  });

  conn.bindHistory({
    asked(chatId) {
      // A history answer states what is still pending on the chat; clear first so a request resolved while away stops showing as open.
      chats().clearPendingPermissions(chatId);
      chats().setReplaying(chatId, true);
    },
    received(event: ChatHistoryEvent, held) {
      const { chatId, entries } = event;
      if (isResident(chatId)) {
        // The reader asked for older entries: the window widens to hold them.
        if (held)
          growChatWindow(
            chatId,
            entries.filter((e) => ((e as { seq?: number }).seq ?? held.first) < held.first).length,
          );
        return 'show';
      }
      // Nobody holds this chat in memory: the rows hear of it and the device keeps the transcript.
      chats().applyEvents(entries as WireEvent[]);
      keepTranscripts(entries as WireEvent[], (id) => conn.history.span(id));
      return 'cache';
    },
    settled(event) {
      chats().setReplaying(event.chatId, false);
      chats().dropClosedApprovals(event);
      if (event.turnEnds?.length && isResident(event.chatId))
        chats().noteHistoryTurnEnds(event.chatId, event.turnEnds);
    },
    reset(chatId) {
      chatPlatform().persistence.dropTranscript(chatId);
      chats().clearTimeline(chatId, true);
    },
  });

  conn.onLink({ closed: (info) => info.current && chats().clearReplaying() });
}

/** The chats this surface follows: the ones it names and every chat whose transcript it holds. */
export function followChats(conn: Connection, follow: ChatFollow): void {
  conn.follow(() => {
    const { chats: rows, timelines } = chats();
    const ids = new Set(follow.following());
    for (const [chatId, timeline] of Object.entries(timelines))
      if (timeline.length > 0 && rows[chatId] !== undefined) ids.add(chatId);
    return ids;
  });
  conn.focus(() => follow.focused());

  let stopWatching: (() => void) | null = null;
  conn.onLink({
    started() {
      const unsubChats = useChatStore.subscribe((now, prev) => {
        if (now.timelines !== prev.timelines) conn.followChanged();
      });
      const unsubSurface = follow.watch(() => conn.followChanged());
      stopWatching = () => {
        unsubChats();
        unsubSurface();
      };
    },
    stopped() {
      stopWatching?.();
      stopWatching = null;
    },
  });
}

/** Open a chat: keep its transcript in memory, paint what the device holds of it, then ask the server for what is newer. Returns the track the device's copy belongs to. */
export async function openChat(conn: Connection, chatId: string): Promise<string | null> {
  chats().show(chatId);
  const held = await chatPlatform().persistence.loadTranscript(chatId);
  if (held) {
    const cuts = chats().applyEvents(held.events as WireEvent[]);
    // Answers to cached questions carry no seq, so they are not among the events.
    for (const { requestId, steps } of held.resolutions)
      for (const step of steps)
        chats().resolvePermission(chatId, requestId, step.decision, step.answers, {
          ended: step.ended,
          fromCache: true,
        });
    conn.history.restore(chatId, held.span);
    for (const [id, droppedBelow] of cuts) conn.history.trimmed(id, droppedBelow);
  }
  conn.requestHistory(chatId);
  return held?.branchId ?? null;
}
