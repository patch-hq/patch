import { encode, FEED_CATCH_UP_REQUEST_ID, FEED_LAST_SCREEN_REQUEST_ID } from '@patch/wire';
import type { FeedFollow, WireEvent } from '@patch/wire';
import type { ConnectedSurface } from '../areas/connections.js';
import type { Logger } from 'pino';
import type { ChatState } from '../chat-state.js';
import type { RecordStore } from '../record-store.js';
import { onSurfaceTrack } from '../surface-entry.js';
import { branchesEventOf } from '../chat-row.js';
import { openRequestIds, pendingRequests } from '../pending-requests.js';
import type { QueueTracker } from '../queue-tracker.js';

export const HISTORY_PAGE_DEFAULT = 100;
/** The most one page carries; a followed chat's catch-up comes in pages this size. */
export const HISTORY_PAGE_MAX = 500;
/** The most entry bytes one page frame carries (one entry bigger than this goes alone): a frame has to cross a thin link inside the surface's patience. */
export const HISTORY_PAGE_BYTES = 64 * 1024;

/** How many live entries a surface may have waiting on its history page before it is dropped to resync. */
export const CATCH_UP_BUFFER = 1000;

export interface HistoryDeps {
  logger: Pick<Logger, 'error'>;
  chatState: Pick<ChatState, 'open' | 'held' | 'factsOf'>;
  records: Pick<RecordStore, 'page' | 'openRequests'>;
  queueTracker?: Pick<QueueTracker, 'snapshot'>;
}

export interface HistoryAsk {
  requestId: string;
  chatId: string;
  branchId?: string;
  after?: number;
  before?: number;
  limit?: number;
}

type Running = Extract<WireEvent, { type: 'chat.running' }>;
type Delta = Extract<WireEvent, { type: 'chat.message_delta' }>;

/** Answers surfaces' history requests (spec/03 § Chat history) and follows (spec/03 § Account feed). */
export class ChatHistory {
  /** Each chat's latest `chat.running`; absent means nothing is running. */
  private readonly running = new Map<string, Running>();

  /** Each chat's reply in flight, as its deltas have built it; gone once a later entry is recorded. */
  private readonly replies = new Map<string, { messageSeq: number; text: string }>();

  /** Live events held back for a surface whose history page for a chat is still being read. */
  private readonly catchingUp = new WeakMap<ConnectedSurface, Map<string, WireEvent[]>>();

  constructor(private readonly deps: HistoryDeps) {}

  /**
   * A live event for `conn`'s chat: held, and true, while the surface's page of that chat is being read, so
   * every entry is in the page or sent after it. A surface that falls too far behind is dropped; it resyncs
   * from its position when it reconnects.
   */
  divert(conn: ConnectedSurface, chatId: string, event: WireEvent): boolean {
    const held = this.catchingUp.get(conn)?.get(chatId);
    if (held === undefined) return false;
    if (held.length >= CATCH_UP_BUFFER) {
      conn.socket.close(1013, 'too far behind');
      return true;
    }
    held.push(event);
    return true;
  }

  noteDelta(e: Delta): void {
    const held = this.replies.get(e.chatId);
    const before = held?.messageSeq === e.messageSeq ? held.text : '';
    this.replies.set(e.chatId, {
      messageSeq: e.messageSeq,
      text: before.slice(0, e.offset) + e.delta,
    });
  }

  /** An entry at or past the reply's seq finishes it: the record has it now. */
  noteRecorded(chatId: string, seq: number): void {
    const held = this.replies.get(chatId);
    if (held !== undefined && seq >= held.messageSeq) this.replies.delete(chatId);
  }

  noteRunning(event: Running): void {
    if (event.items.length === 0 && event.problems === undefined) this.running.delete(event.chatId);
    else this.running.set(event.chatId, event);
  }

  /** The host sends its non-empty lists again on return, so an empty one must not linger. */
  forgetRunningOn(hostId: string): void {
    for (const chatId of this.running.keys()) {
      if (this.deps.chatState.held(chatId)?.hostId === hostId) this.running.delete(chatId);
    }
    for (const chatId of this.replies.keys()) {
      if (this.deps.chatState.held(chatId)?.hostId === hostId) this.replies.delete(chatId);
    }
  }

  /**
   * One page of a chat's record, every request still open on it, its waiting
   * messages, then what it has running, its reply so far, so a surface that
   * reloads draws what a live one shows. Resolves with the highest seq the page holds.
   */
  private async send(conn: ConnectedSurface, ask: HistoryAsk): Promise<number> {
    const row = await this.deps.chatState.open(ask.chatId);
    // A chat the server holds no row of has no branches to read by.
    const track = row && { branches: row.branches, branchId: ask.branchId ?? row.activeBranchId };
    const [page, pending] = await Promise.all([
      this.deps.records.page(ask.chatId, {
        ...(ask.after !== undefined ? { after: ask.after } : {}),
        ...(ask.before !== undefined ? { before: ask.before } : {}),
        limit: ask.limit ?? HISTORY_PAGE_DEFAULT,
        maxBytes: HISTORY_PAGE_BYTES,
        ...(track ? { track } : {}),
      }),
      pendingRequests(this.deps.records, ask.chatId, row, track?.branchId),
    ]);
    const open = row && openRequestIds(row, this.deps.chatState.factsOf(ask.chatId));
    // Before the history, so a surface knows the active branch when it folds the pending requests.
    if (row) conn.socket.send(encode(branchesEventOf(row)));
    conn.socket.send(
      encode({
        type: 'chat.history',
        requestId: ask.requestId,
        chatId: ask.chatId,
        ...(ask.branchId !== undefined ? { branchId: ask.branchId } : {}),
        entries: page.entries,
        more: page.more,
        through: page.through,
        pending: row ? pending.map((r) => onSurfaceTrack(r, row.activeBranchId)) : pending,
        ...(open ? { open } : {}),
        queued: this.deps.queueTracker?.snapshot(ask.chatId) ?? [],
        turnEnds: page.turnEnds,
      }),
    );
    conn.socket.send(
      encode(
        this.running.get(ask.chatId) ?? { type: 'chat.running', chatId: ask.chatId, items: [] },
      ),
    );
    const reply = this.replies.get(ask.chatId);
    if (reply !== undefined) {
      conn.socket.send(
        encode({
          type: 'chat.message_delta',
          chatId: ask.chatId,
          messageSeq: reply.messageSeq,
          delta: reply.text,
          offset: 0,
        }),
      );
    }
    return Math.max(-1, ...page.entries.map((e) => (e as { seq?: number }).seq ?? -1));
  }

  /**
   * Start watching a chat and send its history together. Live events wait while the page is read and follow
   * it, minus what the page already holds: every entry is either in the page or sent live after it, never
   * both and never neither.
   */
  watch(conn: ConnectedSurface, ask: HistoryAsk, stillWanted: () => boolean = () => true): void {
    if (conn.socket.readyState !== conn.socket.OPEN || !stillWanted()) return;
    conn.watchedChats.add(ask.chatId);
    const held: WireEvent[] = [];
    const chats = this.catchingUp.get(conn) ?? new Map<string, WireEvent[]>();
    this.catchingUp.set(conn, chats);
    chats.set(ask.chatId, held);
    void this.send(conn, ask).then(
      (through) => {
        if (chats.get(ask.chatId) === held) chats.delete(ask.chatId);
        if (conn.socket.readyState !== conn.socket.OPEN) return;
        for (const event of held) {
          const seq = (event as { seq?: number }).seq;
          if (seq === undefined || seq > through) conn.socket.send(encode(event));
        }
      },
      (err: Error) => {
        if (chats.get(ask.chatId) === held) chats.delete(ask.chatId);
        this.deps.logger.error(
          { err: err.message, chatId: ask.chatId, surfaceId: conn.surfaceId },
          'history read failed; dropping the surface so it resyncs',
        );
        conn.socket.close(1011, 'history read failed');
      },
    );
  }

  /** A chat the device holds nothing of gets its last screen, not its first entries (spec/05 § Loading). */
  follow(conn: ConnectedSurface, follow: readonly FeedFollow[]): void {
    for (const f of follow) {
      const holdsNothing = f.after < 0 && f.branchId === undefined;
      this.watch(
        conn,
        {
          requestId: holdsNothing ? FEED_LAST_SCREEN_REQUEST_ID : FEED_CATCH_UP_REQUEST_ID,
          chatId: f.chatId,
          ...(f.branchId !== undefined ? { branchId: f.branchId } : {}),
          ...(holdsNothing
            ? { limit: HISTORY_PAGE_DEFAULT }
            : { after: f.after, limit: HISTORY_PAGE_MAX }),
        },
        () => conn.followedChats === undefined || conn.followedChats.has(f.chatId),
      );
    }
  }
}
