// Host link: the sockets hosts dial into the server's `/ws` (spec/10 § Host
// registration), one per host, and the two numbered paths over them.
//
//   host -> server   the host outbox. Each `host.outbox` frame is recorded by
//                    `HostIngest`, then its position is acknowledged, and only
//                    what was recorded is. A frame that is refused is set aside in a
//                    dead-letter file, said in its chat and on the bell, and
//                    acknowledged; the link stays up.
//   server -> host   the host inbox (`host-inbox.ts`). A person's message is on
//                    disk before anyone is told it was accepted, and is sent with
//                    its position until the host acknowledges it.
//
// Everything else a surface or the server sends a host is a live request or
// control: sent now if the host is linked, and logged as not sent if it is not.
// Those are sent again by whoever still wants them.
//
// One socket PER HOST: attaching a second socket for the same host closes the
// older; a socket for a different host is independent.

import { forHostProtocol } from './legacy-job-source.js';
import { HOST_PING_INTERVAL_MS, HOST_SILENCE_TIMEOUT_MS } from './host-away.js';
import type WebSocket from 'ws';
import type { Logger } from 'pino';
import { IngressReader } from './wire-ingress.js';
import {
  encode,
  isInboxEvent,
  isOutboxEvent,
  type ChatForkRequestEvent,
  type ChatInputEvent,
  type ChatSideRequestEvent,
  type WireEvent,
} from '@patch/wire';
import type { HostIngest } from './host-ingest.js';
import type { HostInbox, InboxEntry } from './host-inbox.js';

/** What a handler of a host frame says about it. `refused`: not recorded, do not acknowledge. */
/** What the server's queue may take before it is sent: a message, an edit's fork or a side thread. */
export type RoutedMessage = ChatInputEvent | ChatForkRequestEvent | ChatSideRequestEvent;

export type HostFrameVerdict = 'refused' | void;
/** A handler that must wait for the record answers with a promise; one that rejects means the record is not durable. */
export type HostEventHandler = (
  event: WireEvent,
  fromHostId: string | null,
) => HostFrameVerdict | Promise<HostFrameVerdict>;

/** The gate sees every frame a host sends before any handler and returns what to pass on. */
export type HostEventGate = (
  event: WireEvent,
  fromHostId: string | null,
) => WireEvent | Promise<WireEvent>;

export interface HostLink {
  /**
   * The host on the other end of this link (spec/02 § Host identity).
   *
   * Presence frames name the host they describe, and the authority on which
   * host that is has to be the link itself — reading it back from a registry
   * lookup is how an anonymous `host.offline` gets attributed to the wrong
   * host once there is more than one. `null` before any host has ever
   * attached, in which case there is nothing truthful to announce.
   *
   * With several hosts linked this is the ACCOUNT-DEFAULT host (the one
   * running the Manager): the one an unaddressed, chat-less frame belongs to. Anything
   * host-specific must use `sendTo` / `onlineHostIds` instead.
   */
  hostId(): string | null;
  /** Every host with a live link right now. */
  onlineHostIds(): string[];
  /** Is this host's link live? */
  isOnline(hostId: string): boolean;
  /** The wire protocol the host spoke when it last attached; 0 for one that never has. */
  hostProtocol(hostId: string): number;
  /**
   * Send an event to ONE named host. An inbox event (`isInboxEvent`) is written
   * to the server's disk first and throws if that fails; any other event is sent
   * now. Returns whether it went (or is held): false means it was not sent
   * because the host is not linked, and the caller says so to whoever asked.
   */
  sendTo(hostId: string, surfaceId: string, event: WireEvent, opts?: { direct?: boolean }): boolean;
  /**
   * Let the server's message queue take every message (`chat.input`, an edit's
   * fork, a side thread) before it is sent, whoever sends it. `direct` sends one
   * past the router: the queue's own hand-over.
   */
  setInputRouter?(router: (surfaceId: string, event: RoutedMessage) => boolean): void;
  /** Subscribe to per-host online/offline transitions. Returns unsub. */
  onHostStatus(handler: (hostId: string, status: 'online' | 'offline') => void): () => void;
  /**
   * Send an event from a surface up to the host that owns it: the host the
   * frame names, else the host the frame's chat lives on, else the host
   * running the Manager.
   */
  send(surfaceId: string, event: WireEvent): boolean;
  /**
   * Subscribe to events arriving from any host. The handler is told WHICH
   * host sent the frame — a cross-host relay has to know the source to avoid
   * bouncing a frame back to the host that raised it. A handler that returns
   * `refused` for a frame from the host's outbox stops that frame being
   * acknowledged and closes the link. Returns unsub.
   */
  onEvent(handler: HostEventHandler): () => void;
  /** Subscribe to online/offline transitions. Returns unsub. */
  onStatus(handler: (status: 'online' | 'offline') => void): () => void;
  /** Current connection status. */
  status(): 'online' | 'offline';
  /**
   * Epoch-ms of the last time the host link transitioned to `online`, or
   * null if it has never connected. Powers the Settings "host — last
   * heartbeat" line (spec/14 ## Routes; G4 settings task).
   */
  lastConnectedAt(): number | null;
  /**
   * DEV/TEST seam — synthesise an inbound host event into the same handler
   * pipeline a real socket frame would feed. Used by the dev-diag routes to
   * exercise host→surface flows (e.g. `device.session`) against the mock
   * stack, where there is no physical host emitting them. Never reachable in
   * production: the dev-diag routes are gated off there.
   */
  injectHostEvent(event: WireEvent): void;
  /**
   * Look at every frame a host sends before any handler does. The gate returns
   * the frame to pass on, which may be a changed copy. Frames from
   * `injectHostEvent` are not gated.
   */
  setEventGate?(gate: HostEventGate): void;
  /**
   * Drop a host that was removed from the account: close its live socket
   * if any (which announces it offline like any drop), then discard its link
   * state and its inbox — what is owed to it can never be delivered. Returns
   * true if a live socket was closed.
   */
  forget(hostId: string): boolean;
  close(): Promise<void>;
}

/** How long acknowledgements of a host's outbox are gathered into one frame. */
export const OUTBOX_ACK_DELAY_MS = 100;

/** How long an inbox entry waits for its acknowledgement before it is sent again. */
export const INBOX_RESEND_MS = 5_000;

/**
 * When the dead-letter file cannot be written the link is dropped, and the host
 * redials and resends straight into the same failure. The drop is held back by
 * this much, doubling per consecutive failure up to the cap, so an unwritable
 * disk is a slow, loud retry rather than a hot loop.
 */
export const DEAD_LETTER_RETRY_BASE_MS = 1_000;
export const DEAD_LETTER_RETRY_MAX_MS = 60_000;

/**
 * Hand an event to every subscriber, each on its own: one that throws is logged
 * and the rest still get the event. A throw out of the loop used to skip every
 * later subscriber and escape the socket's `message` listener, where on a real
 * socket it is an uncaught exception. Says whether any handler refused or threw:
 * either way the frame was not fully taken.
 */
export function fanOut(
  handlers: Iterable<HostEventHandler>,
  event: WireEvent,
  from: string | null,
  log: (err: Error) => void,
): { refused: boolean; pending: Promise<boolean> | null } {
  let refused = false;
  const waiting: Array<Promise<HostFrameVerdict>> = [];
  for (const h of handlers) {
    try {
      const verdict = h(event, from);
      if (verdict instanceof Promise) waiting.push(verdict);
      else if (verdict === 'refused') refused = true;
    } catch (err) {
      refused = true;
      log(err instanceof Error ? err : new Error(String(err)));
    }
  }
  const pending =
    waiting.length === 0
      ? null
      : Promise.all(waiting).then((verdicts) => verdicts.includes('refused'));
  return { refused, pending };
}

export interface InboundHostLinkOptions {
  logger: Logger;
  /** The numbered, persisted path to hosts (spec/01 § Host inbox). */
  inbox: HostInbox;
  /** What a host's frames become in the record, and the ledger of outbox positions taken. */
  ingest: HostIngest;
  /**
   * An entry a host sent was refused and set aside, or a frame could not be read
   * (spec/01 § Host outbox). `chatId` is absent when it was not about one chat: the
   * server shows it to the account, not only the log.
   */
  onRefused?: (refused: { hostId: string; chatId?: string; message: string }) => void;
  /**
   * Which host a chat lives on (the server's ChatState). A frame that names
   * no host but names a chat belongs to that chat's host — routing it to
   * "whichever host is attached" is the exact bug host addressing exists to
   * prevent. Absent before the registry is wired.
   */
  resolveChatHost?: (chatId: string) => string | null;
  /**
   * The host running the Manager (spec/06) — where a frame that names neither a
   * host nor a chat belongs (special threads, job dispatch, locks).
   */
  managerHostId?: () => string | null;
  /**
   * Every host this account has ever registered (`Registry.registeredHostIds`)
   * — NOT just the ones with a live link right now. Tells "the Manager host is
   * this account's only possible answer" from "more than one host this chat
   * could live on, and guessing risks asking the wrong one."
   */
  registeredHostIds?: () => string[];
  /** A host's display name (`Registry.hostName`), falling back to its id. */
  hostName?: (hostId: string) => string | undefined;
  /**
   * Liveness probing of host sockets (spec/12 § Host → server disconnect). A
   * host that vanishes without closing (lid shut, wifi gone) leaves a TCP link
   * that looks open for minutes; a protocol ping every interval, and a
   * terminate when no pong or frame has arrived within the timeout, turns that
   * into an offline transition within seconds. Defaults to the real values.
   */
  keepalive?: { pingIntervalMs: number; pongTimeoutMs: number };
  /** Test seam for `INBOX_RESEND_MS`. */
  inboxResendMs?: number;
  /** Test seam for `DEAD_LETTER_RETRY_BASE_MS`. */
  deadLetterRetryBaseMs?: number;
}

/** One host's live link state. */
interface HostLinkState {
  socket: WebSocket | null;
  status: 'online' | 'offline';
  connectedAt: number | null;
  /** inbox position → when it was last put on this host's socket. */
  sentAt: Map<number, number>;
}

/**
 * Inbound-connection-backed HostLink for ANY NUMBER of hosts. Each host
 * dials `/ws` and the hello gate hands us its authenticated socket via
 * `attach(socket, hostId, …)`; this object keeps one entry per host and
 * routes each surface frame to the host it is about.
 */
export class InboundHostLink implements HostLink {
  private readonly hosts = new Map<string, HostLinkState>();
  private readonly protocols = new Map<string, number>();
  /** Consecutive failed dead-letter writes per host; cleared by one that works. */
  private readonly deadLetterFailures = new Map<string, number>();
  private readonly eventHandlers = new Set<HostEventHandler>();
  private readonly statusHandlers = new Set<(s: 'online' | 'offline') => void>();
  private readonly hostStatusHandlers = new Set<
    (hostId: string, s: 'online' | 'offline') => void
  >();
  private eventGate: HostEventGate | null = null;
  /** Last host to attach — the account default when nothing else names one. */
  private lastAttachedHostId: string | null = null;
  private closed = false;

  constructor(private readonly opts: InboundHostLinkOptions) {}

  private linkFor(hostId: string): HostLinkState {
    let link = this.hosts.get(hostId);
    if (!link) {
      link = { socket: null, status: 'offline', connectedAt: null, sentAt: new Map() };
      this.hosts.set(hostId, link);
    }
    return link;
  }

  /**
   * The account-default host: the Manager host when the registry names one
   * (and it is known here), else the host that most recently attached, else
   * any host we have ever seen. `null` when no host has ever attached.
   */
  hostId(): string | null {
    const manager = this.opts.managerHostId?.() ?? null;
    if (manager !== null) return manager;
    if (this.lastAttachedHostId !== null) return this.lastAttachedHostId;
    return this.hosts.keys().next().value ?? null;
  }

  onlineHostIds(): string[] {
    return [...this.hosts.entries()].filter(([, l]) => l.status === 'online').map(([id]) => id);
  }

  /** The wire protocol the host spoke when it last attached; 0 for one that never has. */
  hostProtocol(hostId: string): number {
    return this.protocols.get(hostId) ?? 0;
  }

  isOnline(hostId: string): boolean {
    return this.hosts.get(hostId)?.status === 'online';
  }

  /**
   * Bind an authenticated host socket for ONE host. Frames arriving on it
   * feed `onEvent`; socket close detaches that host only. What the inbox owes
   * the host is sent at once. A second socket for the SAME host closes the
   * older one; a socket for a DIFFERENT host is independent.
   */
  attach(
    socket: WebSocket,
    hostId: string,
    attachOpts: { outboxEpoch: string; protocol: number },
  ): void {
    if (this.closed) {
      try {
        socket.close();
      } catch {
        // ignore — shutting down
      }
      return;
    }
    const link = this.linkFor(hostId);
    if (link.socket && link.socket !== socket) {
      this.opts.logger.warn({ hostId }, 'host re-attached; closing previous host socket');
      const prev = link.socket;
      link.socket = null;
      // Force a genuine offline transition NOW, before the new socket takes
      // over. Without this, the trailing `setStatus(hostId, 'online')`
      // below is a no-op (status never left 'online'), `onHostStatus`
      // handlers never see the drop, and `resolveInFlightChatsOnHostOffline`
      // (ws-hub.ts) never runs — stranding any chat that was running on the
      // now-dead process. `prev.close()`'s own async 'close' handler can't
      // cover this either: by the time it fires, `link.socket` already
      // points at the new socket, so its `link.socket !== socket` guard
      // bails.
      this.setStatus(hostId, 'offline');
      try {
        prev.close();
      } catch {
        // ignore — already gone
      }
    }

    link.socket = socket;
    this.protocols.set(hostId, attachOpts.protocol);
    link.sentAt.clear();
    this.lastAttachedHostId = hostId;
    this.opts.ingest.beginOutbox(hostId, attachOpts.outboxEpoch);

    // Liveness: any frame or pong counts as a sign of life.
    const { pingIntervalMs, pongTimeoutMs } = this.opts.keepalive ?? {
      pingIntervalMs: HOST_PING_INTERVAL_MS,
      pongTimeoutMs: HOST_SILENCE_TIMEOUT_MS,
    };
    let lastAlive = Date.now();
    let lastTick = lastAlive;
    const keepalive = setInterval(() => {
      const now = Date.now();
      const ranLate = now - lastTick > 2 * pingIntervalMs;
      lastTick = now;
      if (ranLate) {
        // This process stalled: what the host sent meanwhile is still unread, so
        // the silence is ours, not the host's.
        lastAlive = now;
      }
      if (Date.now() - lastAlive > pongTimeoutMs) {
        this.opts.logger.warn(
          { hostId, silentMs: Date.now() - lastAlive },
          'host silent; dropping',
        );
        socket.terminate();
        return;
      }
      socket.ping();
    }, pingIntervalMs);
    keepalive.unref();
    socket.on('pong', () => {
      lastAlive = Date.now();
    });

    // What the inbox owes is sent again until acknowledged: a socket that went
    // half-open takes a frame and loses it without saying so.
    const resend = setInterval(
      () => this.deliverInbox(hostId, socket),
      this.opts.inboxResendMs ?? INBOX_RESEND_MS,
    );
    resend.unref();

    // The outbox position recorded so far on this link, acknowledged a moment
    // later so a burst of events is one acknowledgement.
    let ackThrough = -1;
    let ackTimer: NodeJS.Timeout | null = null;
    // Set once this link failed to keep something it must keep (a record that could
    // not be made durable, a refused frame that could not be set aside). From then
    // on it takes no more frames: a later position acknowledged would vouch for the
    // one that was not kept.
    let broken = false;
    // One flush at a time per link: positions recorded while one is on its way
    // to disk are acknowledged by the next.
    let flushing = false;
    const sendAck = (): void => {
      ackTimer = null;
      if (broken || link.socket !== socket || socket.readyState !== socket.OPEN) return;
      if (flushing) {
        ackTimer = setTimeout(sendAck, OUTBOX_ACK_DELAY_MS);
        ackTimer.unref();
        return;
      }
      flushing = true;
      const through = ackThrough;
      // The record is on disk, and so is the ledger, before the host is told.
      this.opts.ingest.flush(hostId, through).then(
        () => {
          flushing = false;
          if (broken || link.socket !== socket || socket.readyState !== socket.OPEN) return;
          socket.send(encode({ type: 'host.outbox_ack', through }));
        },
        (err: unknown) => {
          flushing = false;
          this.opts.logger.error(
            { err: (err as Error).message, hostId, through },
            'host outbox: the record could not be made durable; not acknowledging, dropping the link so the host resends',
          );
          broken = true;
          socket.close(1011, 'record write failed');
        },
      );
    };
    const noteRecorded = (position: number): void => {
      this.opts.ingest.taken(hostId, position);
      if (position > ackThrough) ackThrough = position;
      if (ackTimer) return;
      ackTimer = setTimeout(sendAck, OUTBOX_ACK_DELAY_MS);
      ackTimer.unref();
    };
    /**
     * A frame the record would not take, set aside whole in the host's dead-letter
     * file and said loudly, in the chat it was about. Only that frame is refused:
     * its position is acknowledged so the host's outbox moves on, and nothing else
     * on the link is touched. A link closed over one bad frame would be redialled
     * and refused again, taking every other chat of the host down with it.
     */
    const setAside = (
      why: string,
      position: number,
      raw: unknown,
      event: WireEvent | null,
    ): void => {
      this.opts.logger.error(
        { hostId, position, type: event?.type, why },
        'host frame refused: set aside in the dead-letter file and acknowledged, the host carries on',
      );
      const chatId = (event as { chatId?: unknown } | null)?.chatId;
      const said = `The server would not record an entry from ${this.opts.hostName?.(hostId) ?? hostId} (${why}). It was set aside and the host carries on.`;
      try {
        this.opts.ingest.deadLetter(
          hostId,
          position,
          raw,
          why,
          typeof chatId === 'string' && chatId.length > 0 ? { chatId, said } : undefined,
        );
      } catch (err) {
        // Not on disk: it must not be acknowledged, or it is lost without a trace.
        this.opts.logger.error(
          { err: (err as Error).message, hostId, position },
          'host frame refused and could not be set aside; not acknowledging, dropping the link',
        );
        // Taking no more frames now, but the drop is delayed with a growing backoff.
        broken = true;
        const failures = (this.deadLetterFailures.get(hostId) ?? 0) + 1;
        this.deadLetterFailures.set(hostId, failures);
        const delay = Math.min(
          DEAD_LETTER_RETRY_MAX_MS,
          (this.opts.deadLetterRetryBaseMs ?? DEAD_LETTER_RETRY_BASE_MS) * 2 ** (failures - 1),
        );
        const drop = setTimeout(() => socket.close(1011, 'dead-letter write failed'), delay);
        drop.unref();
        socket.once('close', () => clearTimeout(drop));
        return;
      }
      this.deadLetterFailures.delete(hostId);
      // Seen by whoever looks later too: on the bell, and by a surface that opens the chat.
      this.opts.onRefused?.({
        hostId,
        ...(typeof chatId === 'string' && chatId.length > 0 ? { chatId } : {}),
        message: said,
      });
      if (typeof chatId === 'string' && chatId.length > 0) {
        const notice: WireEvent = {
          type: 'chat.error',
          chatId,
          error: {
            code: 'record_refused',
            message: said,
          },
        };
        this.inject(notice, null);
      }
      noteRecorded(position);
    };

    socket.on('close', () => {
      clearInterval(keepalive);
      clearInterval(resend);
      if (ackTimer) clearTimeout(ackTimer);
    });

    // The host can be newer than this server (spec/03 § Forward compatibility):
    // what it added is read past, and said once per link rather than per frame.
    const reader = new IngressReader(this.opts.logger, { hostId });
    // Frames are dealt with one after another, so each is dispatched in the order the host sent it. What the
    // record answers later is settled in that order too: an acknowledgement covers every position below it.
    let frames: Promise<void> = Promise.resolve();
    let settled: Promise<void> = Promise.resolve();
    const fail = (err: unknown): void => {
      if (broken) return;
      this.opts.logger.error(
        { err: (err as Error).message, hostId },
        'host frame: the record could not take it; not acknowledging, dropping the link so the host resends',
      );
      broken = true;
      socket.close(1011, 'record write failed');
    };
    const settle = (
      done: Promise<boolean> | null,
      sooner: string | null,
      finish: (refusedWhy: string | null) => void,
    ): void => {
      settled = settled
        .then(async () => {
          if (broken) return;
          const late = done === null ? false : await done;
          finish(sooner ?? (late ? 'the record would not take it' : null));
        })
        .catch(fail);
    };
    const onFrame = async (buf: Buffer): Promise<void> => {
      let event: WireEvent;
      let outboxPosition: number | null = null;
      let rawInner: unknown = null;
      try {
        const read = reader.read(buf);
        if (read === null) return;
        event = read;
        if (event.type === 'host.outbox') {
          outboxPosition = event.position;
          rawInner = event.event;
        }
      } catch (err) {
        const message = (err as Error).message;
        this.opts.logger.error({ err: message, hostId }, 'host frame could not be read; dropped');
        // Every frame is logged; the user is told once per kind of failure per
        // link, not once per frame (a stream of identical notices hides the one
        // that matters).
        reader.once(`refused:${message.slice(0, 200)}`, () =>
          this.opts.onRefused?.({
            hostId,
            message: `A frame from ${this.opts.hostName?.(hostId) ?? hostId} could not be read and was dropped (${message.slice(0, 120)}).`,
          }),
        );
        return;
      }
      if (outboxPosition !== null) {
        const position = outboxPosition;
        // The wrapped event is a frame in its own right: validated as one.
        const unreadable = (why: string): void =>
          settle(null, null, () => {
            if (this.opts.ingest.alreadyTaken(hostId, position)) noteRecorded(position);
            else setAside(why, position, rawInner, null);
          });
        try {
          const inner = reader.read(JSON.stringify(rawInner));
          if (inner === null) {
            // An entry type this server does not know: the host is newer. It is
            // kept whole in the dead-letter file rather than dropped, and said.
            unreadable(
              'an entry type this server does not know yet; the host is newer than the server',
            );
            return;
          }
          event = inner;
        } catch (err) {
          unreadable(`not a valid frame: ${(err as Error).message}`);
          return;
        }
      }
      if (event.type === 'host.inbox_ack') {
        this.opts.inbox.ack(hostId, event.epoch, event.through);
        return;
      }
      if (outboxPosition === null) {
        if (isOutboxEvent(event)) {
          // The outbox is the only way a transcript event reaches the record
          // (spec/01 § Host outbox): one sent bare would be kept by nobody. It has
          // no position to acknowledge; it is refused and the link carries on.
          this.opts.logger.error(
            { hostId, type: event.type },
            'host sent a transcript event outside its outbox; refused',
          );
          return;
        }
        const bare = await this.handleHostFrame(event, hostId);
        settle(bare.done, null, () => undefined);
        return;
      }
      const position = outboxPosition;
      if (this.opts.ingest.alreadyTaken(hostId, position)) {
        // A resend of a position already recorded: the host just did not hear
        // the acknowledgement. Say it again.
        settle(null, null, () => noteRecorded(position));
        return;
      }
      const handled = await this.handleHostFrame(event, hostId);
      const framed = event;
      settle(handled.done, handled.why, (why) => {
        if (why === null) noteRecorded(position);
        else setAside(why, position, framed, framed);
      });
    };
    socket.on('message', (raw: WebSocket.RawData) => {
      lastAlive = Date.now();
      if (link.socket !== socket || broken) return;
      const buf = Array.isArray(raw) ? Buffer.concat(raw) : (raw as Buffer);
      frames = frames.then(() => onFrame(buf)).catch(fail);
    });

    socket.on('close', (code: number, reason: Buffer) => {
      if (link.socket !== socket) return;
      this.opts.logger.warn({ hostId, code, reason: reason.toString() }, 'host socket closed');
      link.socket = null;
      this.setStatus(hostId, 'offline');
    });

    socket.on('error', (err: Error) => {
      this.opts.logger.warn({ err: err.message, hostId }, 'host socket error');
      // `close` follows on its own.
    });

    this.opts.logger.info({ hostId }, 'host attached');
    this.setStatus(hostId, 'online');
    this.deliverInbox(hostId, socket, true);
  }

  /**
   * Run one host frame through the gate and the handlers, once its chat is held. `why` says at once that a
   * handler would not take it; `done` settles when the handlers that wait for the record have, true if one
   * refused. A frame from the outbox is not acknowledged unless every handler took it.
   */
  private async handleHostFrame(
    event: WireEvent,
    hostId: string,
  ): Promise<{ why: string | null; done: Promise<boolean> | null }> {
    if (this.opts.ingest.isForeignSpecialThread(event, hostId)) {
      // The Manager thread are the account's, and live on the host
      // running the Manager (spec/06 § Where special threads run). A copy a
      // different host still carries is not the account's thread: what it says
      // about one is not recorded.
      return { why: 'a thread this host does not run', done: null };
    }
    const gated = this.eventGate ? await this.eventGate(event, hostId) : event;
    await this.opts.ingest.prepare(gated);
    const { refused, pending } = fanOut(this.eventHandlers, gated, hostId, (err) =>
      this.opts.logger.error(
        { err: err.message, hostId, type: gated.type },
        'host event handler threw',
      ),
    );
    return { why: refused ? 'the record would not take it' : null, done: pending };
  }

  /** Put everything the inbox owes `hostId` on its socket (all of it, or what is overdue). */
  private deliverInbox(hostId: string, socket: WebSocket, all = false): void {
    const link = this.hosts.get(hostId);
    if (!link || link.socket !== socket || socket.readyState !== socket.OPEN) return;
    const now = Date.now();
    const overdue = this.opts.inboxResendMs ?? INBOX_RESEND_MS;
    for (const entry of this.opts.inbox.pending(hostId)) {
      const sent = link.sentAt.get(entry.position);
      if (!all && sent !== undefined && now - sent < overdue) continue;
      this.transmit(hostId, link, entry);
    }
  }

  private transmit(hostId: string, link: HostLinkState, entry: InboxEntry): void {
    if (!link.socket || link.status !== 'online') return;
    link.sentAt.set(entry.position, Date.now());
    link.socket.send(
      encode({
        type: 'host.inbox',
        epoch: this.opts.inbox.epochOf(hostId),
        position: entry.position,
        event: entry.event as never,
      }),
    );
  }

  send(surfaceId: string, event: WireEvent): boolean {
    const named = (event as { hostId?: unknown }).hostId;
    if (typeof named === 'string' && named.length > 0) {
      return this.sendTo(named, surfaceId, event);
    }
    const chatId = (event as { chatId?: unknown }).chatId;
    if (typeof chatId === 'string' && chatId.length > 0) {
      const host = this.opts.resolveChatHost?.(chatId) ?? null;
      if (host !== null && host.length > 0) {
        return this.sendTo(host, surfaceId, event);
      }
      // The server does not know this chat's host. With ONE host ever registered
      // the Manager-host answer below IS that chat's host. With more, a guess can
      // be WRONG — a chat on a different host would be misrouted and come back a
      // false `chat_not_found` — so say so now instead of holding a message for a
      // host nobody can name.
      const registered = this.opts.registeredHostIds?.() ?? [];
      if (registered.length > 1) {
        this.tellChatHostUnknown(chatId, surfaceId, event);
        // The surface was told in the chat already.
        return true;
      }
    }
    const fallback = this.hostId();
    if (fallback === null) {
      this.opts.logger.error(
        { type: event.type, surfaceId },
        'host-link: no host to route this frame to; not sent',
      );
      return false;
    }
    return this.sendTo(fallback, surfaceId, event);
  }

  /**
   * Tell the requesting surface, in the chat, that this chat's host is not
   * known. `daemon_unavailable`, not `chat_not_found`: the chat is not gone, and
   * surfaces treat this code as self-resolving once a `chat.state` lands.
   */
  private tellChatHostUnknown(chatId: string, surfaceId: string, event: WireEvent): void {
    this.opts.logger.warn(
      { chatId, surfaceId, type: event.type },
      'host-link: the chat host is unknown; telling the surface, not sent',
    );
    const names = (this.opts.registeredHostIds?.() ?? [])
      .filter((id) => !this.isOnline(id))
      .map((id) => this.opts.hostName?.(id) ?? id);
    const notice: WireEvent = {
      type: 'chat.error',
      chatId,
      error: {
        code: 'daemon_unavailable',
        message:
          names.length === 0
            ? "This chat's host is not known to the server. Message not sent."
            : `This chat's host is not known to the server (${names.join(' or ')} offline). Message not sent.`,
      },
      forSurfaceId: surfaceId,
    };
    this.inject(notice, null);
  }

  /**
   * Held messages have expired undelivered (spec/12 § Host-offline UX). The
   * notice that replaced each at its inbox position goes to the host if it is
   * here, and every surface is told in the chat with a `held_message_expired`
   * error. Never silent.
   */
  private inputRouter: ((surfaceId: string, event: RoutedMessage) => boolean) | undefined;

  setInputRouter(router: (surfaceId: string, event: RoutedMessage) => boolean): void {
    this.inputRouter = router;
  }

  sendTo(
    hostId: string,
    surfaceId: string,
    event: WireEvent,
    opts?: { direct?: boolean },
  ): boolean {
    event = forHostProtocol(event, this.hostProtocol(hostId));
    if (
      (event.type === 'chat.input' ||
        event.type === 'chat.fork_request' ||
        event.type === 'chat.side_request') &&
      opts?.direct !== true &&
      this.inputRouter?.(surfaceId, event)
    )
      return true;
    const link = this.linkFor(hostId);
    if (isInboxEvent(event)) {
      // On disk before anyone is told it was accepted. A throw here means it was
      // not accepted: the caller says so to whoever sent it.
      const entry = this.opts.inbox.append(hostId, surfaceId, event);
      if (link.socket && link.status === 'online') this.transmit(hostId, link, entry);
      return true;
    }
    if (link.socket && link.status === 'online') {
      link.socket.send(encode(event));
      return true;
    }
    this.opts.logger.warn(
      { hostId, surfaceId, type: event.type },
      'host-link: host not linked; frame not sent',
    );
    return false;
  }

  onEvent(handler: HostEventHandler): () => void {
    this.eventHandlers.add(handler);
    return () => {
      this.eventHandlers.delete(handler);
    };
  }

  onStatus(handler: (s: 'online' | 'offline') => void): () => void {
    this.statusHandlers.add(handler);
    return () => {
      this.statusHandlers.delete(handler);
    };
  }

  onHostStatus(handler: (hostId: string, s: 'online' | 'offline') => void): () => void {
    this.hostStatusHandlers.add(handler);
    return () => {
      this.hostStatusHandlers.delete(handler);
    };
  }

  /** Account-wide: online while ANY host is linked. */
  status(): 'online' | 'offline' {
    return this.onlineHostIds().length > 0 ? 'online' : 'offline';
  }

  lastConnectedAt(): number | null {
    let latest: number | null = null;
    for (const link of this.hosts.values()) {
      if (link.connectedAt !== null && (latest === null || link.connectedAt > latest)) {
        latest = link.connectedAt;
      }
    }
    return latest;
  }

  injectHostEvent(event: WireEvent): void {
    this.inject(event, this.hostId());
  }

  /** An event the server makes, shown to the handlers as a host's would be. Nobody acknowledges it. */
  private inject(event: WireEvent, from: string | null): void {
    const { pending } = fanOut(this.eventHandlers, event, from, (err) =>
      this.opts.logger.error({ err: err.message, type: event.type }, 'event handler threw'),
    );
    pending?.catch((err: Error) =>
      this.opts.logger.error({ err: err.message, type: event.type }, 'event handler failed'),
    );
  }

  setEventGate(gate: HostEventGate): void {
    this.eventGate = gate;
  }

  /**
   * spec/10 ## Revocation — sever one host's live socket (if any) without
   * permanently closing the link. A revoked host's next hello is rejected by
   * the gate; this just stops the currently-open socket from relaying. Returns
   * true if a live socket was closed.
   */
  terminateHostSocket(hostId?: string): boolean {
    const ids = hostId !== undefined ? [hostId] : [...this.hosts.keys()];
    let closedAny = false;
    for (const id of ids) {
      const link = this.hosts.get(id);
      if (!link?.socket) continue;
      const socket = link.socket;
      link.socket = null;
      this.setStatus(id, 'offline');
      closedAny = true;
      try {
        socket.close();
      } catch {
        // ignore — already gone
      }
    }
    return closedAny;
  }

  forget(hostId: string): boolean {
    const closed = this.terminateHostSocket(hostId);
    this.hosts.delete(hostId);
    this.opts.inbox.forget(hostId);
    if (this.lastAttachedHostId === hostId) this.lastAttachedHostId = null;
    return closed;
  }

  private setStatus(hostId: string, s: 'online' | 'offline'): void {
    const link = this.linkFor(hostId);
    if (link.status === s) return;
    const accountBefore = this.status();
    link.status = s;
    if (s === 'online') link.connectedAt = Date.now();
    for (const h of this.hostStatusHandlers) h(hostId, s);
    const accountAfter = this.status();
    if (accountBefore !== accountAfter) {
      for (const h of this.statusHandlers) h(accountAfter);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const [id, link] of this.hosts.entries()) {
      const socket = link.socket;
      link.socket = null;
      this.setStatus(id, 'offline');
      if (!socket) continue;
      try {
        socket.close();
      } catch {
        // ignore — already gone
      }
    }
  }
}
