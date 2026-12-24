// What a device holds of each chat's history (spec/03 § Chat history, § Account feed).
//
// A chat is held as one contiguous span of seqs. Entries arriving live are not
// the same as holding the history behind them, so a cursor taken from "highest
// seq seen" skips whatever came before. The ledger instead extends the span only
// by pages the server answered and, while the socket is "level", by live entries.
//
// A socket is level for a chat once an answer reached the chat's latest seq: the
// server starts the watch and sends the page in one tick, so every later entry on
// that socket arrives live with no gap, until the watch is dropped or the socket closes.

import {
  FEED_CATCH_UP_REQUEST_ID,
  FEED_LAST_SCREEN_REQUEST_ID,
  type ChatHistoryEvent,
} from './events.js';

/** Seqs `first..last` are all held. `last < first` is a chat known to be empty. */
export type Span = { first: number; last: number; atStart: boolean };

export type AskKind = 'last' | 'before' | 'after';
export type HistoryRequest = {
  requestId: string;
  chatId: string;
  after?: number;
  before?: number;
  limit: number;
};
type Ask = { kind: AskKind; watched: boolean };

const HISTORY_PAGE = 100;
const FORWARD_PAGE = 500;

/** A persisted frame: an integer `seq` of at least 0. Deltas carry none; optimistic echoes are negative. */
export function isDurable(event: object): event is { seq: number } {
  const seq = (event as { seq?: unknown }).seq;
  return typeof seq === 'number' && Number.isInteger(seq) && seq >= 0;
}

const feedAsk = (requestId: string): Ask | undefined =>
  requestId === FEED_LAST_SCREEN_REQUEST_ID
    ? { kind: 'last', watched: true }
    : requestId === FEED_CATCH_UP_REQUEST_ID
      ? { kind: 'after', watched: true }
      : undefined;

const seqOf = (entry: object | undefined): number | undefined =>
  (entry as { seq?: number } | undefined)?.seq;

/** The page joins what is held only if they overlap; otherwise the page is the newer fact and wins. */
function merge(held: Span | undefined, page: Span): Span {
  if (!held || held.last < page.first || held.first > page.last) return page;
  const lower = held.first <= page.first ? held : page;
  return { first: lower.first, last: Math.max(held.last, page.last), atStart: lower.atStart };
}

export class HistoryLedger {
  private readonly spans = new Map<string, Span>();
  private readonly seeded = new Set<string>();
  private readonly level = new Set<string>();
  private readonly asks = new Map<string, Map<string, Ask>>();
  private readonly listeners = new Set<() => void>();
  private nextId = 0;

  constructor(private readonly options: { seed?: (chatId: string) => Span | null } = {}) {}

  span(chatId: string): Span | undefined {
    if (!this.seeded.has(chatId)) {
      this.seeded.add(chatId);
      const seeded = this.options.seed?.(chatId);
      if (seeded) this.spans.set(chatId, seeded);
    }
    return this.spans.get(chatId);
  }

  cursor(chatId: string): number {
    return this.span(chatId)?.last ?? -1;
  }

  hasOlder(chatId: string): boolean {
    const span = this.span(chatId);
    return span !== undefined && !span.atStart;
  }

  loadingEarlier(chatId: string): boolean {
    return this.outstanding(chatId, (ask) => ask.kind === 'before');
  }

  /** Pages asked for, or the feed's own catch-up, are still to arrive on this socket. */
  get waiting(): boolean {
    return this.asks.size > 0;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * The request for what the device lacks after its span, or the last screen when it holds
   * nothing. Null when the socket is already level or a forward ask is out, unless forced.
   */
  forward(chatId: string, { force = false }: { force?: boolean } = {}): HistoryRequest | null {
    if (
      !force &&
      (this.level.has(chatId) || this.outstanding(chatId, (ask) => ask.kind !== 'before'))
    )
      return null;
    const span = this.span(chatId);
    return span
      ? this.ask(chatId, 'after', true, { after: span.last, limit: FORWARD_PAGE })
      : this.ask(chatId, 'last', true, { limit: HISTORY_PAGE });
  }

  earlier(chatId: string): HistoryRequest | null {
    const span = this.span(chatId);
    if (!span || span.atStart || this.loadingEarlier(chatId)) return null;
    const request = this.ask(chatId, 'before', true, { before: span.first, limit: HISTORY_PAGE });
    this.emit();
    return request;
  }

  /** Record the account feed's own catch-up for newly followed chats, so opening one does not ask again. */
  noteFollow(chatIds: Iterable<string>): void {
    for (const chatId of chatIds) {
      const held = this.cursor(chatId) >= 0;
      this.record(chatId, held ? FEED_CATCH_UP_REQUEST_ID : FEED_LAST_SCREEN_REQUEST_ID, {
        kind: held ? 'after' : 'last',
        watched: true,
      });
    }
  }

  /** Fold in an answer; returns the next forward page to ask for when one remains. */
  answered(event: ChatHistoryEvent): HistoryRequest | null {
    const { chatId, requestId, entries, more, through } = event;
    const ask = this.asks.get(chatId)?.get(requestId) ?? feedAsk(requestId);
    if (!ask) return null;
    this.forget(chatId, requestId);
    const held = this.span(chatId);
    let next: HistoryRequest | null = null;
    if (ask.kind === 'last') {
      this.set(
        chatId,
        merge(held, { first: seqOf(entries[0]) ?? through + 1, last: through, atStart: !more }),
      );
      if (ask.watched) this.level.add(chatId);
    } else if (held && ask.kind === 'before') {
      this.set(chatId, { ...held, first: seqOf(entries[0]) ?? held.first, atStart: !more });
    } else if (held) {
      const reached = more ? seqOf(entries.at(-1)) : through;
      if (reached === undefined)
        throw new Error(`chat.history for ${chatId} says more but holds no entries`);
      const last = Math.max(held.last, reached);
      this.set(chatId, { ...held, last });
      if (more) next = this.ask(chatId, 'after', ask.watched, { after: last, limit: FORWARD_PAGE });
      else if (ask.watched) this.level.add(chatId);
    }
    return next;
  }

  /** A durable entry arrived on the socket; it extends the span only when nothing can lie between. */
  live(chatId: string, seq: number): void {
    const span = this.level.has(chatId) ? this.span(chatId) : undefined;
    if (span && seq > span.last) this.set(chatId, { ...span, last: seq });
  }

  /** The device dropped everything up to and including `droppedBelow`. */
  trimmed(chatId: string, droppedBelow: number): void {
    const span = this.span(chatId);
    if (span && droppedBelow + 1 > span.first) {
      this.set(chatId, { ...span, first: droppedBelow + 1, atStart: false });
    }
  }

  /** A span known from a cache; it does not make the socket level. */
  restore(chatId: string, span: Span): void {
    this.set(chatId, merge(this.span(chatId), span));
  }

  /** The chat's outstanding asks will not be answered (refused, or a follow-up not sent); what is held stays. */
  abandon(chatId: string): void {
    if (this.asks.delete(chatId)) this.emit();
  }

  reset(chatId: string): void {
    this.seeded.add(chatId);
    this.spans.delete(chatId);
    this.level.delete(chatId);
    this.asks.delete(chatId);
    this.emit();
  }

  /**
   * The server stopped watching every chat not in `keep`. Their later answers still
   * extend the span but cannot make it level, and the feed's own asks are never answered.
   */
  dropWatch(keep?: ReadonlySet<string>): void {
    for (const chatId of this.level) if (!keep?.has(chatId)) this.level.delete(chatId);
    for (const [chatId, open] of this.asks) {
      if (keep?.has(chatId)) continue;
      for (const [requestId, ask] of open) {
        if (feedAsk(requestId)) open.delete(requestId);
        else ask.watched = false;
      }
      if (open.size === 0) this.asks.delete(chatId);
    }
    this.emit();
  }

  /** The socket closed or opened: nothing asked on the old one will be answered, and no watch survives. */
  socketClosed(): void {
    this.level.clear();
    this.asks.clear();
    this.emit();
  }

  private outstanding(chatId: string, match: (ask: Ask) => boolean): boolean {
    for (const ask of this.asks.get(chatId)?.values() ?? []) if (match(ask)) return true;
    return false;
  }

  private ask(
    chatId: string,
    kind: AskKind,
    watched: boolean,
    range: Pick<HistoryRequest, 'after' | 'before' | 'limit'>,
  ): HistoryRequest {
    const requestId = `h${++this.nextId}`;
    this.record(chatId, requestId, { kind, watched });
    return { requestId, chatId, ...range };
  }

  private record(chatId: string, requestId: string, ask: Ask): void {
    const open = this.asks.get(chatId) ?? new Map<string, Ask>();
    open.set(requestId, ask);
    this.asks.set(chatId, open);
  }

  private forget(chatId: string, requestId: string): void {
    const open = this.asks.get(chatId);
    open?.delete(requestId);
    if (open?.size === 0) this.asks.delete(chatId);
  }

  private set(chatId: string, span: Span): void {
    this.spans.set(chatId, span);
    this.emit();
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
