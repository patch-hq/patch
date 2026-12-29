import {
  CLOSE_CLIENT_TOO_OLD,
  CLOSE_SERVER_RESTARTING,
  HistoryLedger,
  encode,
  isDurable,
  type WireEvent,
} from '@patch/wire';
import { answerChallenge } from '../lib/deviceProof.js';
import { connectionPlatform, credentialPlatform } from '../platform.js';
import { Batcher } from './batch.js';
import { Credentials } from './credentials.js';
import { Feed, type FollowSource } from './feed.js';
import {
  SERVER_TOO_OLD,
  createFrameReader,
  olderServerProtocol,
  sayServerTooOld,
} from './frames.js';
import { History, type HistoryPort } from './history.js';
import { Liveness, PATIENT_LIMIT_MS } from './liveness.js';
import { Redial, TOO_OLD_RETRY_MS } from './reconnect.js';
import type { Signal } from './signal.js';
import { EventRegistry, type EventOf } from './registry.js';

const CONNECTING = 0;
const OPEN = 1;
const HEARTBEAT: WireEvent = { type: 'surface.heartbeat' };

/** What `send` throws with no open socket: the offline case, which callers that queue for later tell apart from a real failure. */
export const NOT_CONNECTED_MESSAGE = 'Connection: not connected';

/** The types the connection reads itself; features learn of them through `onLink`. */
const CORE_EVENT_TYPES: ReadonlySet<string> = new Set([
  'surface.heartbeat_ack',
  'auth.challenge',
  'auth.ok',
  'auth.revoked',
  'auth.expired',
  'feed.reset',
  'chat.history',
]);

export type LinkState = 'connecting' | 'connected' | 'reconnecting' | 'offline';

/**
 * The link as the connection derives it, published whole: it is the one writer of these three facts.
 * `connected` means the server has greeted this device. `updating`: the server announced a restart and
 * the greeting has not come yet. `dialFailed`: a socket was lost before any greeting since the link was last up.
 */
export interface LinkStatus {
  state: LinkState;
  updating: boolean;
  dialFailed: boolean;
}
export type AuthOk = EventOf<'auth.ok'>;

/** What a feature may learn of the link. Wire events are owned through the registry; these are the connection's own facts. */
export interface LinkHooks {
  /** `connect()` was called. */
  started?(): void;
  link?(link: LinkStatus): void;
  /** A socket reached OPEN. Not a connection: the server has not greeted it. */
  opened?(url: string): void;
  /**
   * Every socket close, including a failed dial and a teardown. `current`: it was the live socket, not one already
   * replaced. `dropped`: the link was lost, as opposed to this connection being closed on purpose.
   */
  closed?(info: {
    code: number;
    reason: string;
    at: number;
    current: boolean;
    dropped: boolean;
  }): void;
  retryAt?(at: number | null): void;
  /** The socket answered a frame it owed an answer to. */
  proven?(): void;
  /** The server greeted us: the connection has started the heartbeat, announced the open chat and resumed the feed. */
  authenticated?(ok: AuthOk): void;
  /** The feed holds nothing this device can continue from: reload the chat index. */
  feedReset?(): void;
  /** The surface came back in front of the user with the socket still open. */
  foregrounded?(): void;
  /** The connection was closed or ended for good. */
  stopped?(): void;
}

export interface ConnectionOptions {
  /** What this device holds of each chat's history. */
  ledger: HistoryLedger;
  /** False for a surface the server refuses history to: it never asks, and no chat owner binds a port. */
  readsHistory: boolean;
}

/**
 * The link to the server and nothing else: handshake, liveness, reconnect, credential verdicts, compat,
 * and the history and feed protocols. Features learn of wire events through the registry and of link
 * facts through `onLink`; the connection imports no store.
 */
export class Connection {
  readonly registry = new EventRegistry();
  /** What this device holds of each chat's history; it outlives sockets. */
  readonly history: HistoryLedger;
  private readonly frames = createFrameReader();
  private readonly reads: History | null;
  private readonly feed: Feed;
  private readonly liveness: Liveness;
  private readonly redial: Redial;
  private readonly batcher: Batcher;
  private readonly hooks: LinkHooks[] = [];
  private focusSource: (() => string | null) | null = null;
  private ws: WebSocket | null = null;
  private closed = true;
  private link: LinkStatus | null = null;
  private greeted = false;
  private stopActive: (() => void) | null = null;
  private serverVersion: string | undefined;
  private serverTooOld = false;
  private readonly credentials: Credentials;
  private readonly unowned = new Set<string>();

  constructor(private readonly options: ConnectionOptions) {
    const link = {
      isOpen: () => this.isOpen,
      send: (event: WireEvent) => this.safeSend(event),
    };
    this.history = options.ledger;
    this.feed = new Feed(options.ledger, link);
    this.reads = options.readsHistory
      ? new History(options.ledger, {
          ...link,
          flush: () => this.batcher.flush(),
          route: (event) => this.route(event),
        })
      : null;
    this.liveness = new Liveness({
      beat: () => this.safeSend(HEARTBEAT),
      queued: () => this.ws!.bufferedAmount,
      waiting: () => options.ledger.waiting,
      dead: () => this.forceReconnect('no answer from the server'),
      alive: () => this.emit('proven'),
    });
    this.redial = new Redial({
      dial: () => this.dial(),
      retryAt: (at) => this.emit('retryAt', at),
      restartOver: () => this.publish({ updating: false }),
    });
    this.credentials = new Credentials({
      isClosed: () => this.closed,
      end: () => this.end(),
      reconnecting: () => this.publish({ state: 'reconnecting' }),
      redialNow: () => this.reconnectNow(),
      redialLater: () => this.redial.schedule(),
    });
    this.batcher = new Batcher({
      committed: (batch) => {
        for (const event of batch) {
          if (isDurable(event) && 'chatId' in event && typeof event.chatId === 'string')
            options.ledger.live(event.chatId, event.seq);
        }
      },
      failed: (error) =>
        connectionPlatform().clientUpdate.storeFailed(`store apply failed: ${error.message}`),
    });
  }

  own: EventRegistry['own'] = (type, handle) => this.registry.own(type, handle);
  ownStream: EventRegistry['ownStream'] = (types, sink) => this.registry.ownStream(types, sink);
  ignore: EventRegistry['ignore'] = (reasons) => this.registry.ignore(reasons);

  onLink(hooks: LinkHooks): void {
    this.hooks.push(hooks);
  }

  /** Hear another owner's signal for as long as this connection lives, so a rebuilt connection does not leave its listeners behind. */
  listen<T>(signal: Signal<T>, listener: (value: T) => void): void {
    this.onLink({ stopped: signal.subscribe(listener) });
  }

  /** A feature's chats to follow. Call `followChanged` when what it would return changes. */
  follow(source: FollowSource): void {
    this.feed.addSource(source);
  }

  followChanged(): void {
    this.feed.schedule();
  }

  /** The chat in front of the user, announced to the server at every greeting. */
  focus(source: () => string | null): void {
    this.focusSource = source;
  }

  bindHistory(port: HistoryPort): void {
    this.reads?.bind(port);
  }

  /** The wire event types in `all` that nobody owns, ignores or lets the connection consume. */
  unclaimed(all: readonly string[]): string[] {
    return this.registry.unclaimed(all.filter((type) => !CORE_EVENT_TYPES.has(type)));
  }

  /** True once the feed has been resumed on the current socket. */
  get feedResumed(): boolean {
    return this.feed.held() !== undefined;
  }

  get isOpen(): boolean {
    return this.ws?.readyState === OPEN;
  }

  connect(): void {
    if (this.stopActive !== null) return;
    this.closed = false;
    this.link = null;
    this.emit('started');
    this.dial();
    this.stopActive = connectionPlatform().appActive.subscribe((active) =>
      this.appActiveChanged(active),
    );
  }

  close(): void {
    this.closed = true;
    connectionPlatform().report.endCondition(SERVER_TOO_OLD);
    this.redial.stop();
    this.feed.stop();
    this.batcher.flush();
    this.liveness.stop();
    this.stopActive?.();
    this.stopActive = null;
    this.ws?.close();
    this.ws = null;
    this.publish({ state: 'offline' });
    this.emit('stopped');
  }

  /** Send a frame; throws when the socket is not open. */
  send(event: WireEvent): void {
    if (!this.ws || this.ws.readyState !== OPEN) throw new Error(NOT_CONNECTED_MESSAGE);
    this.transmit(this.ws, event);
  }

  /** Best-effort send for frames that are sent again on reconnect. */
  safeSend(event: WireEvent): void {
    if (this.ws?.readyState === OPEN) this.transmit(this.ws, event);
  }

  /** Dial at once, abandoning the backoff wait (Retry now). */
  reconnectNow(): void {
    if (this.closed) return;
    this.redial.redialNow();
    this.abandonSocket();
    this.dial();
  }

  /**
   * Something doubts the link: a request got no answer, the machine woke. An open socket must answer a heartbeat or
   * be dropped; a dial already in flight is the answer; a connection waiting out its backoff dials now.
   */
  suspect(): void {
    if (this.closed) return;
    if (this.isOpen) return this.safeSend(HEARTBEAT);
    if (this.ws?.readyState !== CONNECTING) this.reconnectNow();
  }

  /**
   * The route to the server changed. A socket, or a dial, on the old route will never be answered, so the device
   * dials afresh at once: a dial that failed on the old network says nothing about the server.
   */
  routeChanged(): void {
    if (this.closed) return;
    this.publish({ dialFailed: false });
    this.reconnectNow();
  }

  /**
   * The socket is not answering: drop it and redial after the backoff, which re-registers this surface and
   * redelivers what is pending. Waiting matters: a server too slow to answer is not helped by a fresh dial and
   * everything that follows it. A dial that never finished is a dial that failed.
   */
  forceReconnect(reason: string): void {
    if (this.closed || this.ws === null) return;
    console.warn(`[patch] link lost: ${reason}`);
    this.abandonSocket();
    this.options.ledger.socketClosed();
    this.publish({ state: 'reconnecting', ...(this.greeted ? {} : { dialFailed: true }) });
    this.redial.schedule();
  }

  /** The desktop menu-bar popover hides without a visibility change; its main process drives these. */
  foreground(): void {
    this.safeSend({ type: 'surface.foregrounded' });
    this.liveness.start();
  }

  background(): void {
    this.safeSend({ type: 'surface.backgrounded' });
    this.liveness.stop();
  }

  requestHistory(chatId: string, opts?: { force?: boolean }): void {
    this.reads?.request(chatId, opts);
  }

  loadEarlier(chatId: string): void {
    this.reads?.earlier(chatId);
  }

  restartHistory(chatId: string): void {
    this.reads?.restart(chatId);
  }

  /** Commit chat events still inside the batch window. */
  flush(): void {
    this.batcher.flush();
  }

  syncFollow(): void {
    this.feed.sync();
  }

  /** A heartbeat owes an answer. Any other frame is followed by one, so the answer proves it arrived, unless the link was asked a moment ago. */
  private transmit(ws: WebSocket, event: WireEvent): void {
    ws.send(encode(event));
    if (event.type === HEARTBEAT.type) this.liveness.owe();
    else if (this.greeted && this.liveness.probeDue()) this.transmit(ws, HEARTBEAT);
    // The hub reads `chatId: null` as "unsubscribe from everything" bar the followed chats.
    if (event.type === 'chat.focus_change' && event.chatId === null)
      this.options.ledger.dropWatch(this.feed.held());
  }

  private publish(change: Partial<LinkStatus>): void {
    const prev = this.link;
    const next: LinkStatus = {
      state: 'connecting',
      updating: false,
      dialFailed: false,
      ...prev,
      ...change,
    };
    if (
      prev?.state === next.state &&
      prev.updating === next.updating &&
      prev.dialFailed === next.dialFailed
    )
      return;
    this.link = next;
    this.emit('link', next);
  }

  private abandonSocket(): void {
    this.liveness.stop();
    const existing = this.ws;
    this.ws = null;
    try {
      existing?.close();
    } catch {
      // Closing a socket that already died can throw; it is being replaced either way.
    }
  }

  private emit<K extends keyof LinkHooks>(
    key: K,
    ...args: Parameters<NonNullable<LinkHooks[K]>>
  ): void {
    for (const hooks of this.hooks)
      (hooks[key] as ((...a: unknown[]) => void) | undefined)?.(...args);
  }

  private dial(): void {
    const platform = connectionPlatform();
    const credential = credentialPlatform().load();
    if (credential === null) {
      this.end();
      credentialPlatform().refused('this device is not linked yet', { neverLinked: true });
      return;
    }
    // Once connected and dropped the surface stays reconnecting/offline through the redials.
    if (this.link?.state !== 'reconnecting' && this.link?.state !== 'offline')
      this.publish({ state: 'connecting' });
    this.greeted = false;
    const url = platform.socketUrl();
    const ws = new WebSocket(url);
    this.ws = ws;
    this.liveness.owe(PATIENT_LIMIT_MS);
    this.options.ledger.socketClosed();
    this.feed.reset();
    this.serverTooOld = false;

    ws.onopen = () => {
      this.liveness.heard();
      ws.send(encode(platform.hello(credential)));
      this.liveness.owe();
      this.emit('opened', url);
    };

    ws.onmessage = (msg) => {
      // A socket already replaced can still deliver a frame it had in flight; answering on the successor may still be CONNECTING.
      if (this.ws !== ws || this.serverTooOld) return;
      this.liveness.heard();
      const data = typeof msg.data === 'string' ? msg.data : '';
      const older = olderServerProtocol(data);
      if (older !== null) {
        this.serverTooOld = true;
        sayServerTooOld(older);
        ws.close();
        return;
      }
      const event = this.frames.read(data, this.serverVersion);
      if (event?.type === 'auth.challenge') {
        const { sign } = credentialPlatform();
        void answerChallenge(credential, event.challenge, sign).then((answer) => {
          if (this.ws === ws && ws.readyState === OPEN) ws.send(encode(answer));
        });
      } else if (event) this.route(event);
    };

    ws.onclose = (ev) => this.socketClosed(ws, ev);
    ws.onerror = () => {
      // 'close' follows; browsers do not expose a reason on errored sockets.
    };
  }

  private socketClosed(ws: WebSocket, ev: { code?: number; reason?: string }): void {
    const current = this.ws === ws;
    if (current) {
      this.ws = null;
      this.liveness.stop();
      this.options.ledger.socketClosed();
    }
    const close = { code: ev.code ?? 0, reason: ev.reason ?? '', at: Date.now() };
    this.emit('closed', { ...close, current, dropped: current && !this.closed });
    if (this.closed || !current) return;

    if (this.credentials.atClose(close.code, close.reason)) return;
    if (this.serverTooOld) {
      this.publish({ state: 'offline' });
      this.redial.schedule(TOO_OLD_RETRY_MS);
      return;
    }
    if (close.code === CLOSE_CLIENT_TOO_OLD) {
      this.publish({ state: 'offline' });
      const { retryMs } = connectionPlatform().clientUpdate.tooOld();
      if (retryMs === null) this.end();
      else this.redial.schedule(retryMs);
      return;
    }
    const restarting = close.code === CLOSE_SERVER_RESTARTING;
    this.publish({
      state: 'reconnecting',
      ...(restarting ? { updating: true } : {}),
      ...(this.greeted ? {} : { dialFailed: true }),
    });
    if (restarting) {
      this.redial.restarting();
      this.dial();
      return;
    }
    this.redial.schedule();
  }

  /** Stop dialling for good. */
  private end(): void {
    this.closed = true;
    this.redial.stop();
    this.liveness.stop();
    this.ws?.close();
    this.ws = null;
    this.publish({ state: 'offline' });
    this.emit('stopped');
  }

  private appActiveChanged(active: boolean): void {
    if (this.closed) return;
    if (!this.ws || this.ws.readyState > OPEN) {
      // Back on screen with no socket: dial now rather than sit out the backoff.
      if (active) this.reconnectNow();
      return;
    }
    if (!this.isOpen) return;
    if (active) {
      this.safeSend({ type: 'surface.foregrounded' });
      this.emit('foregrounded');
      this.liveness.start();
    } else {
      this.safeSend({ type: 'surface.backgrounded' });
      this.liveness.stop();
    }
  }

  private authenticated(ok: AuthOk): void {
    const platform = connectionPlatform();
    platform.report.endCondition(SERVER_TOO_OLD);
    this.serverVersion = ok.serverVersion;
    this.redial.greeted();
    this.greeted = true;
    this.publish({ state: 'connected', updating: false, dialFailed: false });
    credentialPlatform()
      .ensureDeviceKey()
      .catch((error: unknown) =>
        console.error('[patch] could not register this device key:', (error as Error).message),
      );
    // A connection made while hidden has to say so, or the chat open in it is taken as looked at.
    if (platform.appActive.isActive()) this.liveness.start();
    else this.safeSend({ type: 'surface.backgrounded' });
    // The hub's record starts afresh on every socket; `null` when nothing is open is itself the state to announce.
    if (this.focusSource) this.send({ type: 'chat.focus_change', chatId: this.focusSource() });
    this.feed.resume();
    this.emit('authenticated', ok);
  }

  private route(event: WireEvent): void {
    switch (event.type) {
      case 'surface.heartbeat_ack':
        return;
      case 'auth.ok':
        return this.authenticated(event);
      case 'auth.revoked':
      case 'auth.expired': {
        return this.credentials.fromFrame(event);
      }
      case 'feed.reset':
        this.feed.reloaded(event.feedPos);
        return this.emit('feedReset');
      case 'chat.history':
        if (this.reads) return this.reads.answered(event);
        break;
      case 'chat.error':
        // A refusal out of band answers the ask; a turn's recorded error does not.
        if (event.seq === undefined) this.options.ledger.abandon(event.chatId);
        break;
    }
    this.feed.notePosition(event);
    const entry = this.registry.entryFor(event.type);
    if (entry?.kind === 'handler') entry.handle(event);
    else if (entry?.kind === 'stream') this.batcher.push(event, entry.sink);
    else if (entry === undefined && !this.unowned.has(event.type)) {
      this.unowned.add(event.type);
      console.error(`[patch] wire: no owner for ${event.type}; it is dropped`);
    }
  }
}
