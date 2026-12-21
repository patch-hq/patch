import type { ChatHistoryEvent, HistoryLedger, Span, WireEvent } from '@patch/wire';

/** What the chat owner does around a history exchange; the connection runs the protocol. */
export interface HistoryPort {
  /** A request for `chatId` is on its way. */
  asked(chatId: string): void;
  /** A page arrived; `held` is the span the ledger held before folding it in. 'show' sends its entries to the stream, 'cache' means the port kept them itself. */
  received(event: ChatHistoryEvent, held: Span | undefined): 'show' | 'cache';
  /** The page's entries have been committed. */
  settled(event: ChatHistoryEvent): void;
  /** What was held of the chat is wrong: forget it. */
  reset(chatId: string): void;
}

/** Reading a chat's history from the server, the way the ledger says (spec/03 § Chat history). */
export class History {
  private port: HistoryPort | null = null;

  constructor(
    readonly ledger: HistoryLedger,
    private readonly link: {
      isOpen(): boolean;
      send(event: WireEvent): void;
      flush(): void;
      route(event: WireEvent): void;
    },
  ) {}

  bind(port: HistoryPort): void {
    this.port = port;
  }

  /** Ask for what this device lacks of a chat; the read also subscribes this surface to the chat's live events. `force` asks again though an ask is out. */
  request(chatId: string, opts?: { force?: boolean }): void {
    if (!this.link.isOpen()) return;
    this.link.flush();
    const request = this.ledger.forward(chatId, opts);
    if (request === null) return;
    this.bound().asked(chatId);
    this.link.send({ type: 'chat.history_request', ...request });
  }

  /** The page before the span held, as the reader scrolls up. */
  earlier(chatId: string): void {
    if (!this.link.isOpen()) return;
    const request = this.ledger.earlier(chatId);
    if (request) this.link.send({ type: 'chat.history_request', ...request });
  }

  restart(chatId: string): void {
    this.ledger.reset(chatId);
    this.bound().reset(chatId);
    this.request(chatId, { force: true });
  }

  /** A page is one frame of many entries: unpack it into the stream, commit at once, and ask for the next. */
  answered(event: ChatHistoryEvent): void {
    const held = this.ledger.span(event.chatId);
    const next = this.ledger.answered(event);
    const port = this.bound();
    const shown = port.received(event, held) === 'show';
    if (shown) for (const entry of event.entries) this.link.route(entry as WireEvent);
    for (const entry of [...event.pending, ...event.queued]) this.link.route(entry as WireEvent);
    this.link.flush();
    port.settled(event);
    if (!next) return;
    if (shown) this.link.send({ type: 'chat.history_request', ...next });
    else this.ledger.abandon(event.chatId);
  }

  private bound(): HistoryPort {
    if (!this.port) throw new Error('history used before a chat owner bound it');
    return this.port;
  }
}
