import { encode, FEED_CATCH_UP_REQUEST_ID, FEED_LAST_SCREEN_REQUEST_ID } from '@patch/wire';
import type { FeedFollow, WireEvent } from '@patch/wire';
import type { ConnectedSurface } from '../areas/connections.js';
import type { ChatRegistry } from '../chat-registry.js';
import { QUESTION_TOOL, type ChatLogStore } from '../chat-log-store.js';
import type { QueueTracker } from '../queue-tracker.js';

export const HISTORY_PAGE_DEFAULT = 100;
/** The most one page carries; a followed chat's catch-up comes in pages this size. */
export const HISTORY_PAGE_MAX = 500;

export interface HistoryDeps {
  chatRegistry: Pick<ChatRegistry, 'get'>;
  chatLogStore?: Pick<ChatLogStore, 'page' | 'openRequests' | 'warm'>;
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

/** Answers surfaces' history requests (spec/03 § Chat history) and follows (spec/03 § Account feed). */
export class ChatHistory {
  /** Each chat's latest `chat.running`; absent means nothing is running. */
  private readonly running = new Map<string, Running>();

  constructor(private readonly deps: HistoryDeps) {}

  noteRunning(event: Running): void {
    if (event.items.length === 0 && event.problems === undefined) this.running.delete(event.chatId);
    else this.running.set(event.chatId, event);
  }

  /** The host sends its non-empty lists again on return, so an empty one must not linger. */
  forgetRunningOn(hostId: string): void {
    for (const chatId of this.running.keys()) {
      if (this.deps.chatRegistry.get(chatId)?.hostId === hostId) this.running.delete(chatId);
    }
  }

  /**
   * One page of a chat's record, every request still open on it, its waiting
   * messages, then what it has running and its branches, so a surface that
   * reloads draws what a live one shows.
   */
  send(conn: ConnectedSurface, ask: HistoryAsk): void {
    const store = this.deps.chatLogStore;
    if (!store) return;
    const row = this.deps.chatRegistry.get(ask.chatId);
    const branches = row?.branches ?? [];
    const activeBranchId = row?.activeBranchId ?? undefined;
    const branchId = ask.branchId ?? activeBranchId;
    const page = store.page(ask.chatId, {
      ...(ask.after !== undefined ? { after: ask.after } : {}),
      ...(ask.before !== undefined ? { before: ask.before } : {}),
      limit: ask.limit ?? HISTORY_PAGE_DEFAULT,
      ...(branchId !== undefined ? { track: { branches, branchId } } : {}),
    });
    // An approval is open only while the chat waits on it; a question stays open until answered.
    const waiting = row?.chatStatus?.state === 'waiting_for_user';
    const pending = store
      .openRequests(ask.chatId)
      .filter(
        (r) =>
          waiting || (r.type === 'chat.permission_request' && r.request.tool === QUESTION_TOOL),
      )
      .filter(
        (r) =>
          r.type !== 'chat.permission_request' ||
          branchId === undefined ||
          (r.branchId ?? activeBranchId) === branchId,
      );
    conn.socket.send(
      encode({
        type: 'chat.history',
        requestId: ask.requestId,
        chatId: ask.chatId,
        ...(ask.branchId !== undefined ? { branchId: ask.branchId } : {}),
        entries: page.entries,
        more: page.more,
        through: page.through,
        pending,
        queued: this.deps.queueTracker?.snapshot(ask.chatId) ?? [],
        turnEnds: page.turnEnds,
      }),
    );
    conn.socket.send(
      encode(
        this.running.get(ask.chatId) ?? { type: 'chat.running', chatId: ask.chatId, items: [] },
      ),
    );
    if (row !== undefined && activeBranchId !== undefined && branches.length > 0) {
      conn.socket.send(
        encode({ type: 'chat.branches', chatId: ask.chatId, activeBranchId, branches }),
      );
    }
  }

  /**
   * Start watching a chat and send its history together: once the record is in
   * memory the watch and the page start in one tick, so every entry is either
   * in the page or sent live after it, never both and never neither.
   */
  watch(conn: ConnectedSurface, ask: HistoryAsk, stillWanted: () => boolean = () => true): void {
    const store = this.deps.chatLogStore;
    const start = (): void => {
      if (conn.socket.readyState !== conn.socket.OPEN || !stillWanted()) return;
      conn.watchedChats.add(ask.chatId);
      this.send(conn, ask);
    };
    if (!store) return start();
    void store.warm(ask.chatId).then(start);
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
