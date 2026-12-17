// The rows of the chats in use, and the writes that keep the roster behind them. A row is held while it is
// recent, pinned, or has something going on; one dropped is already in the roster, or its write is in the
// queue, which a later `open` waits for.

import type { Logger } from 'pino';
import type { TurnDetails } from './chat-facts.js';
import type { ChatSummary } from './chat-summary.js';
import type { Roster } from './roster.js';

/** Rows held at once; the least recently used that is not in use is dropped past it. */
export const HELD_ROWS = 500;

export interface Held {
  row: ChatSummary;
  turn?: TurnDetails;
}

export class HeldRows {
  private readonly rows = new Map<string, Held>();
  private readonly pins = new Set<string>();
  /** The last write of each chat still being written, so the next waits for it. */
  private readonly tails = new Map<string, Promise<unknown>>();
  private readonly inflight = new Set<Promise<unknown>>();

  constructor(
    private readonly roster: Roster,
    private readonly logger: Pick<Logger, 'error'>,
    /** Whether a chat is in use for a reason other than being recent. */
    private readonly inUse: (chatId: string) => boolean,
  ) {}

  get(chatId: string): Held | undefined {
    return this.rows.get(chatId);
  }

  /** The row held, or else read from the roster once the chat's writes have landed. */
  async open(chatId: string): Promise<ChatSummary | undefined> {
    const held = this.rows.get(chatId);
    if (held) return this.hold(chatId, held).row;
    await this.tails.get(chatId);
    const known = this.rows.get(chatId);
    if (known) return known.row;
    const row = await this.roster.get(chatId);
    if (row === undefined) return undefined;
    // A spawn or another open may have held it while the read was out; the held one is newer.
    return (this.rows.get(chatId) ?? this.hold(chatId, { row })).row;
  }

  hold(chatId: string, held: Held): Held {
    this.rows.delete(chatId);
    this.rows.set(chatId, held);
    for (const oldest of this.rows.keys()) {
      if (this.rows.size <= HELD_ROWS) break;
      if (!this.inUse(oldest) && !this.pins.has(oldest) && !this.tails.has(oldest)) {
        this.rows.delete(oldest);
      }
    }
    return held;
  }

  release(chatId: string): void {
    this.rows.delete(chatId);
  }

  /** Keeps a chat's row held, for the work that must answer for it without waiting, until `unpin`. */
  pin(chatId: string): Promise<ChatSummary | undefined> {
    this.pins.add(chatId);
    return this.open(chatId);
  }

  unpin(chatId: string): void {
    this.pins.delete(chatId);
  }

  /** Runs a write of the chat after the ones before it. */
  enqueue<T>(chatId: string, work: () => Promise<T>): Promise<T> {
    const result = (this.tails.get(chatId) ?? Promise.resolve()).then(work);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.tails.set(chatId, tail);
    this.inflight.add(tail);
    void tail.then(() => {
      this.inflight.delete(tail);
      if (this.tails.get(chatId) === tail) this.tails.delete(chatId);
    });
    void result.catch((err) => this.logger.error({ err, chatId }, 'chat-state: write failed'));
    return result;
  }

  /** Writes the row, and once it is stored gives the held row its place in the feed. */
  write(next: ChatSummary): Promise<ChatSummary> {
    return this.enqueue(next.chatId, async () => {
      const stored = await this.roster.upsert(next);
      const held = this.rows.get(next.chatId);
      if (held?.row === next) held.row = { ...next, feedPos: stored.feedPos };
      return stored;
    });
  }

  async settled(): Promise<void> {
    while (this.inflight.size > 0) await Promise.all([...this.inflight]);
  }
}
