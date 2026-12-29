// WireTestClient — a tiny typed WebSocket client used by integration tests.
//
// Lives inside @patch/wire so any package's test suite can import it without
// a circular dep on @patch/server. Uses the `ws` library (Node WebSocket).
//
// Capabilities:
// - hello handshake on connect
// - typed event emitter via `on(eventType, handler)`
// - per-chat seq buffering
// - history pages from the server via `history(chatId, { after | before })`
// - idempotent `sendInput({chatId, message, localId})` (server dedupes)
//
// Per portfolio convention: no fallbacks. If the WS errors we surface it.

import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { encode, decode, decodeCompat } from './codec.js';
import { WIRE_PROTOCOL_VERSION } from './index.js';
import {
  type WireEvent,
  type WireEventType,
  type ClientType,
  type HelloEvent,
  type ChatInputEvent,
  type ChatHistoryRequestEvent,
} from './events.js';

type EventForType<T extends WireEventType> = Extract<WireEvent, { type: T }>;
type Handler<T extends WireEventType> = (event: EventForType<T>) => void;

export interface WireTestClientOptions {
  url: string;
  /** Headers for the connection itself (a relay bridge's key). */
  headers?: Record<string, string>;
  clientType?: ClientType;
  clientVersion?: string;
  auth?: string;
  /** The device identity the hello states; a fresh one per client when not given, so two test clients are never one device. */
  deviceId?: string;
  deviceName?: string;
  /** The installed desktop shell's version, as the desktop app's window states it. */
  clientNativeVersion?: string;
  /** The protocol the hello states; the current one when not given. */
  protocol?: number;
  /** Signs the server's challenge with a device key, as an app does. Without it the client says it has none. */
  prove?: (challenge: string) => string;
  // Connection timeout for the initial handshake; default 5s.
  connectTimeoutMs?: number;
  /**
   * Decode inbound frames the way a reader that may be OLDER than its sender
   * should (spec/03 § Forward compatibility, codec.ts § decodeCompat).
   *
   * Default FALSE — strict — because that is what a test wants: schema drift
   * should fail the test rather than be tolerated. The `patch` CLI sets it,
   * because it is not a test. It is a real long-lived client installed on a
   * host and updated on its own schedule, so it routinely lags the server
   * it talks to; one added field on `chat.state` was enough to end a
   * `patch logs` or TUI session with an uncaught WireDecodeError.
   */
  compat?: boolean;
}

export class WireTestClient {
  private readonly url: string;
  private readonly headers: Record<string, string>;
  private readonly hello: HelloEvent;
  private readonly connectTimeoutMs: number;
  private readonly compat: boolean;
  private readonly prove: WireTestClientOptions['prove'];
  private ws: WebSocket | null = null;
  private readonly handlers = new Map<WireEventType, Set<Handler<WireEventType>>>();
  // Highest seq seen per chatId — used so callers can ask for what is new since it.
  private readonly lastSeqByChat = new Map<string, number>();
  private readonly errorHandlers = new Set<(err: Error) => void>();
  private readonly closeHandlers = new Set<(code: number, reason: string) => void>();

  constructor(opts: WireTestClientOptions) {
    this.url = opts.url;
    this.headers = opts.headers ?? {};
    this.connectTimeoutMs = opts.connectTimeoutMs ?? 5000;
    this.compat = opts.compat ?? false;
    this.prove = opts.prove;
    this.hello = {
      type: 'hello',
      clientType: opts.clientType ?? 'surface-cli',
      clientVersion: opts.clientVersion ?? '0.0.0-test',
      ...(opts.auth !== undefined ? { auth: opts.auth } : {}),
      // Every peer states its protocol; a stand-in host here keeps no outbox file.
      protocol: opts.protocol ?? WIRE_PROTOCOL_VERSION,
      ...(opts.clientType === 'host' ? { outboxEpoch: randomUUID() } : {}),
      deviceId: opts.deviceId ?? randomUUID(),
      deviceName: opts.deviceName ?? 'Test client',
      ...(opts.clientNativeVersion !== undefined
        ? { clientNativeVersion: opts.clientNativeVersion }
        : {}),
    };
  }

  /** Open the socket and send the `hello` frame. Resolves once `hello` is sent. */
  async connect(): Promise<void> {
    if (this.ws) throw new Error('WireTestClient already connected');
    const ws = new WebSocket(this.url, { headers: this.headers });
    this.ws = ws;

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        ws.removeAllListeners();
        // `terminate()` on a still-CONNECTING socket aborts the handshake and
        // emits its OWN 'error' asynchronously (ws's abortHandshake, via
        // process.nextTick) — since we just stripped every listener, that
        // event would otherwise have none attached and crash the process
        // (Node's default behavior for an unhandled EventEmitter 'error').
        // We already reject below with our own descriptive timeout error, so
        // swallow the internal one.
        ws.on('error', () => {});
        ws.terminate();
        reject(new Error(`WireTestClient: connect timeout after ${this.connectTimeoutMs}ms`));
      }, this.connectTimeoutMs);
      ws.once('open', () => {
        clearTimeout(timer);
        resolve();
      });
      ws.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    ws.on('message', (data: WebSocket.RawData) => {
      const buf = Array.isArray(data) ? Buffer.concat(data) : data;
      let event: WireEvent;
      try {
        if (this.compat) {
          const result = decodeCompat(buf as Buffer);
          // An event type this build has never heard of: nothing here could act
          // on it, so it is dropped and counted (codec's compat stats) rather
          // than ending the session.
          if (!result.ok) return;
          event = result.event;
        } else {
          event = decode(buf as Buffer);
        }
      } catch (err) {
        // A frame this build cannot read must not take the owner down with it.
        // Same rule as the socket 'error'/'close' listeners below: hand it to
        // whoever registered for errors, and only if NOBODY did, re-throw on
        // the next tick so a bare test still fails loudly instead of swallowing
        // it. That is what keeps strict mode honest for tests while letting the
        // CLI reconnect.
        if (this.errorHandlers.size > 0) {
          for (const h of this.errorHandlers) h(err as Error);
          return;
        }
        setTimeout(() => {
          throw err;
        }, 0);
        return;
      }
      // A history page's entries reach handlers as frames of their own, as a
      // surface applies them (spec/03 § Chat history): the entries, then what
      // is still waiting on the reader, then what is queued. The page itself
      // comes after, so a handler of it sees them taken in.
      if (event.type === 'chat.history') {
        for (const inner of [...event.entries, ...event.pending, ...event.queued]) {
          const entry = inner as unknown as WireEvent;
          this.recordSeq(entry);
          this.dispatch(entry);
        }
      }
      if (event.type === 'auth.challenge') {
        const signature = this.prove?.(event.challenge);
        ws.send(encode({ type: 'auth.proof', ...(signature ? { signature } : {}) }));
      }
      // A stand-in host takes its inbox as a real host does: each position is
      // acknowledged, and the message inside is what its handlers see.
      if (event.type === 'host.inbox' && this.hello.clientType === 'host') {
        ws.send(encode({ type: 'host.inbox_ack', epoch: event.epoch, through: event.position }));
        this.dispatch(event);
        const inner = decode(JSON.stringify(event.event));
        this.recordSeq(inner);
        this.dispatch(inner);
        return;
      }
      this.recordSeq(event);
      this.dispatch(event);
    });

    // PERSISTENT error/close listeners. The connect promise above consumed its
    // one-shot `once('error')`, leaving the socket with NO error listener — so
    // any post-connect socket error (server drop, mid-teardown reset) would emit
    // an 'error' event with no handler and CRASH the process (Node's default
    // behaviour for unhandled 'error' events). The long-lived TUI hit exactly
    // this. We forward both to registered handlers so the owner (PatchWsClient)
    // can react (reconnect) instead of dying. NOT a fallback that hides the
    // error — it is surfaced to handlers; with none registered we keep the
    // process alive rather than aborting the whole TUI on a transient socket
    // blip.
    ws.on('error', (err: Error) => {
      for (const h of this.errorHandlers) h(err);
    });
    ws.on('close', (code: number, reason: Buffer) => {
      for (const h of this.closeHandlers) h(code, reason.toString());
    });

    ws.send(encode(this.hello));
  }

  /** Subscribe to post-connect socket errors. Returns an unsubscribe fn. */
  onError(handler: (err: Error) => void): () => void {
    this.errorHandlers.add(handler);
    return () => {
      this.errorHandlers.delete(handler);
    };
  }

  /** Subscribe to socket close. Returns an unsubscribe fn. */
  onClose(handler: (code: number, reason: string) => void): () => void {
    this.closeHandlers.add(handler);
    return () => {
      this.closeHandlers.delete(handler);
    };
  }

  async close(): Promise<void> {
    const ws = this.ws;
    if (!ws) return;
    this.ws = null;
    if (ws.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve) => {
      ws.once('close', () => resolve());
      ws.close();
    });
  }

  /** Send any wire event. Useful for tests that drive non-input flows. */
  send(event: WireEvent): void {
    const ws = this.requireOpen();
    ws.send(encode(event));
  }

  /**
   * Idempotent user-input send. `localId` is required by the wire schema;
   * if the caller omits it we synthesise one via `crypto.randomUUID()` so
   * the server can dedupe across retries. Tests asserting dedup behaviour
   * should pass an explicit `localId`.
   */
  sendInput(input: { chatId: string; message: string; localId?: string }): void {
    const event: ChatInputEvent = {
      type: 'chat.input',
      chatId: input.chatId,
      message: input.message,
      localId: input.localId ?? crypto.randomUUID(),
    };
    this.send(event);
  }

  /**
   * Ask the server for a page of a chat's record (spec/03 § Chat history):
   * entries after a position, the page before one, or (neither) its last page.
   * The answer arrives as `chat.history` carrying the returned `requestId`, and
   * each entry in it is also delivered to handlers as a frame of its own.
   */
  history(
    chatId: string,
    at: { after?: number; before?: number; limit?: number; branchId?: string } = {},
  ): string {
    const requestId = crypto.randomUUID();
    const event: ChatHistoryRequestEvent = {
      type: 'chat.history_request',
      requestId,
      chatId,
      ...at,
    };
    this.send(event);
    return requestId;
  }

  /** Last seq seen for a chat, or `undefined` if no chat-scoped event has arrived. */
  lastSeq(chatId: string): number | undefined {
    return this.lastSeqByChat.get(chatId);
  }

  /** Ask for everything after the highest seq seen on this chat (all of it when none). */
  historyFromLastSeen(chatId: string): string {
    return this.history(chatId, { after: this.lastSeqByChat.get(chatId) ?? -1 });
  }

  /** Subscribe to a single event type. Returns an unsubscribe function. */
  on<T extends WireEventType>(eventType: T, handler: Handler<T>): () => void {
    let set = this.handlers.get(eventType);
    if (!set) {
      set = new Set();
      this.handlers.set(eventType, set);
    }
    const generic = handler as unknown as Handler<WireEventType>;
    set.add(generic);
    return () => {
      set?.delete(generic);
    };
  }

  /**
   * Wait for the next event of a given type (with optional predicate).
   *
   * The default deadline is generous on purpose: 2 s was routinely beaten by a
   * loaded CI runner bringing a host online, failing tests whose event did
   * arrive. It stays under the suites' 10 s test timeout so an event that truly
   * never comes is still reported here, by name.
   */
  waitFor<T extends WireEventType>(
    eventType: T,
    predicate?: (event: EventForType<T>) => boolean,
    timeoutMs = 8000,
  ): Promise<EventForType<T>> {
    return new Promise<EventForType<T>>((resolve, reject) => {
      const timer = setTimeout(() => {
        unsub();
        reject(new Error(`WireTestClient.waitFor(${eventType}): timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      const unsub = this.on(eventType, (event) => {
        if (predicate && !predicate(event)) return;
        clearTimeout(timer);
        unsub();
        resolve(event);
      });
    });
  }

  // --- internals ---

  private requireOpen(): WebSocket {
    const ws = this.ws;
    if (!ws) throw new Error('WireTestClient: not connected');
    if (ws.readyState !== WebSocket.OPEN) {
      throw new Error(`WireTestClient: socket not open (readyState=${ws.readyState})`);
    }
    return ws;
  }

  private recordSeq(event: WireEvent): void {
    if (
      'seq' in event &&
      event.seq !== undefined &&
      'chatId' in event &&
      typeof event.chatId === 'string'
    ) {
      const prior = this.lastSeqByChat.get(event.chatId);
      if (prior === undefined || event.seq > prior) {
        this.lastSeqByChat.set(event.chatId, event.seq);
      }
    }
  }

  private dispatch(event: WireEvent): void {
    const set = this.handlers.get(event.type);
    if (!set) return;
    for (const handler of set) {
      handler(event);
    }
  }
}
