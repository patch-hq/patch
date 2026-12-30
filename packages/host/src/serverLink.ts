// Outbound host -> patch-server WebSocket client.
//
// Spec: spec/10-auth.md ("host ... thereafter authenticates to server with
// it"), spec/02-host.md ("Connects to server via WebSocket. Reconnects with
// exponential backoff; buffers outbound events during disconnect."),
// spec/03-wire-protocol.md ## Auth (EdDSA-JWT in the `hello` frame).
//
// The host DIALS INTO the patch-server's /ws endpoint. On open it sends a
// `hello { clientType:'host', clientVersion, auth:<daemonKey JWT> }`. The
// server replies `auth.ok` then `host.online`; thereafter both ends speak
// `@patch/wire` frames.
//
// Reconnect: the FIRST retry is deliberately short (250ms) so a transient miss
// on boot — e.g. the host dialing before the server has finished binding /ws
// on the shared host machine — recovers within about a second rather than
// leaving surfaces stuck in `connecting`/daemon-unknown for a full second
// (spec/12 ## Surface connection state model: "its first reconnect backoff step
// is short (≤1s)"). Thereafter it backs off 1s -> 2s -> 5s -> 10s, capped 30s.
// Transcript events go through the host outbox (spec/02 § Host outbox) and
// nothing else: kept on disk until the server acknowledges them, resent after
// every reconnect. What the server sends the host that must not be lost arrives
// through the host inbox (`host.inbox`, spec/02 § Host inbox): applied once by
// position, then acknowledged. Live-only events queue in an EventBuffer while
// disconnected (cap 10k, drop-oldest with a logged warn) and flush on reconnect;
// nothing the record keeps ever goes through it. NO FALLBACK: a bad daemonKey ->
// the server closes the socket; we surface the close code and keep retrying (a
// revoked key never silently succeeds).
//
// Heartbeat (ws ping/pong): a laptop that sleeps, switches Wi-Fi networks, or
// sits behind a NAT that reaps idle connections can leave this socket reading
// readyState OPEN long after the peer has actually gone - TCP alone does not
// notice a half-open connection without traffic. Without a liveness check,
// `online` (and therefore `isLinkOnline()`, which the artifact-publish and
// jobs RPCs gate on) stays true, so a request gets "sent" into a socket that
// will never answer, and the CALLER's own timeout is the only thing that ever
// notices - reported as a bare `artifact_publish_failed: timed out after
// 15000ms` 502, with no reconnect in sight (2026-09-30, the user's Mac:
// `patch_artifact` failed twice in a row this way). Pinging every
// `heartbeatIntervalMs` and terminating the socket if a pong hasn't landed
// since the last ping turns that silent hang into a prompt, visible
// disconnect plus the normal backoff reconnect.

import WebSocket from 'ws';
import type { HostProof } from '@patch/auth';
import type { Logger } from 'pino';
import {
  CLOSE_CLIENT_TOO_OLD,
  CLOSE_SERVER_RESTARTING,
  MIN_SERVER_PROTOCOL,
  RESTART_RETRY_MS,
  RESTART_WINDOW_MS,
  WIRE_PROTOCOL_VERSION,
  decodeCompat,
  encode,
  isOutboxEvent,
  personFieldOf,
  restartingVersion,
  type AuthOkEvent,
  type HostInboxEvent,
  type WireEvent,
  WireDecodeError,
} from '@patch/wire';
import { EventBuffer, DEFAULT_BUFFER_PER_CHAT } from './eventBuffer.js';
import type { InboxCursor } from './inboxCursor.js';
import type { Outbox } from './outbox.js';
import { ServerAddressRefused } from './serverAddress.js';
import { classifyDrop, describeDrop, type LinkDrop } from './linkDropCause.js';

/**
 * Backoff schedule in ms. First step is short (250ms) so a transient boot-time
 * miss recovers within ~a second (spec/12 ## Surface connection state model);
 * the tail then backs off 1s -> 2s -> 5s -> 10s. Last value is the steady-state
 * cap.
 */
export const BACKOFF_SCHEDULE_MS = [250, 1_000, 2_000, 5_000, 10_000, 30_000] as const;

/** Wait between dials while the server refuses this host as too old: the update is on its way, so redialling sooner only fills the log. */
export const CLIENT_TOO_OLD_RETRY_MS = 5_000;

/** How long a dial may take to reach `auth.ok` before it is dropped and dialled again (spec/12 § Host → server disconnect). */
export const DIAL_TIMEOUT_MS = 30_000;

/** Default `heartbeatIntervalMs` (see heartbeat note above). */
export const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;

/**
 * Default `heartbeatMissesAllowed`. A busy host (2026-11-05: load ~40 on 14
 * cores) answers a pong late; one missed pong must not drop a healthy link.
 * 3 misses at 15s means ~45-60s of silence before the socket is terminated.
 */
export const DEFAULT_HEARTBEAT_MISSES_ALLOWED = 3;

/**
 * Event types this host has already reported as unknown (spec/03 § Forward
 * compatibility). One line the first time is the useful signal — "this host is
 * behind the server"; a line per frame is just volume.
 */
const compatSeen = new Set<string>();

export interface ServerLinkOptions {
  /**
   * The server's WebSocket address, e.g. `wss://<host>/ws`. A function that
   * throws `ServerAddressRefused` keeps the link down without retrying.
   */
  url: string | (() => string);
  /** EdDSA-JWT daemonKey read from ~/.patch/daemon.key. */
  daemonKey: string | (() => string);
  /** This host's proof that the credential is its own, made at each dial (spec/10 § Renewal). */
  hostProof?: () => HostProof | undefined;
  /** Host package version, sent in the hello frame. */
  clientVersion: string;
  /**
   * Short git sha + build instant of this host, sent alongside the version so
   * `GET /api/version` can flag a host built from a different commit to the
   * server it links to (spec/11 § Version reporting). Optional so test harnesses
   * needn't stamp a build.
   */
  clientGitSha?: string;
  clientBuiltAt?: string;
  logger: Logger;
  /** Called for every authenticated inbound wire frame from the server. */
  onFrame?: (event: WireEvent, send: (e: WireEvent) => void) => void | Promise<void>;
  /** An inbox request that changes one of a chat's person-owned fields has been applied or refused. */
  onPersonChangeApplied?: (event: WireEvent) => void;
  /**
   * Called once the server has accepted us (after `auth.ok`). The greeting
   * carries the account's host roster with presence, which this host
   * needs so a cross-chat call naming another host can fail inside the turn
   * when that host is down (spec/03 § Cross-chat tools).
   */
  onAuthed?: (send: (event: WireEvent) => void, greeting: AuthOkEvent) => void;
  /** Called when the link drops (close or error). */
  onDisconnected?: (drop: LinkDrop) => void;
  /**
   * Called when the server's going-away notice arrives, with the version it is
   * restarting into (null for a plain restart). Fires after `onDisconnected`.
   */
  onServerRestarting?: (intoVersion: string | null) => void;
  /**
   * Called when the server refuses this host's hello as too old (close 4426):
   * the server is ahead, so the caller should fetch the matching build now
   * instead of waiting for a scheduled check.
   */
  onClientTooOld?: (reason: string) => void;
  /**
   * Called when a frame arrives BEFORE `auth.ok` that this host cannot decode
   * — in practice the greeting itself. The server and host ship in lockstep,
   * so a greeting this reader rejects means the server has moved on and this
   * host has not: the caller should go and get the matching build. The link
   * drops the socket and keeps reconnecting on its backoff either way, so it is
   * never left open-but-unauthenticated.
   */
  onGreetingUnreadable?: (err: WireDecodeError) => void;
  /**
   * The host outbox (spec/02 § Host outbox), the only way a transcript event
   * leaves this host: kept on disk until the server acknowledges it, and
   * resent after every reconnect.
   */
  outbox: Outbox;
  /**
   * How far this host has applied the server's inbox (spec/02 § Host inbox), kept
   * on disk so a position the server sends again after a restart is applied once.
   */
  inbox: InboxCursor;
  /** Test hooks. */
  wsFactory?: (url: string) => WebSocket;
  /** Extra headers for this address: the key of a relay bridge listening there. */
  dialHeaders?: (url: string) => Record<string, string>;
  backoffSchedule?: readonly number[];
  /** Defaults to `DIAL_TIMEOUT_MS`. */
  dialTimeoutMs?: number;
  /** Cap for the offline buffer (defaults to EventBuffer's 10k). */
  bufferMaxPerChat?: number;
  bufferMaxGlobal?: number;
  /**
   * How often to `ws.ping()` the socket once it is open, to catch a
   * half-open connection a close event will never report (see heartbeat
   * note above). Defaults to 15s; a missed pong is detected on the NEXT
   * tick, so the worst-case detection time is ~2x this value. Overridable
   * for tests, which use a tiny value rather than waiting out the default.
   */
  heartbeatIntervalMs?: number;
  /**
   * Consecutive pings that may go unanswered before the socket is terminated.
   * Tolerates a host too loaded to answer promptly. Defaults to 3.
   */
  heartbeatMissesAllowed?: number;
  /**
   * Test-hook gate (TD3 harness). When `true`, `severForTest` /
   * `bufferSizeForTest` become operative. NEVER set in production: the host
   * boot path (index.ts) does not pass it, and the methods throw if called
   * without it. These are HARNESS affordances to drive the spec/12
   * host→server link-drop scenarios (D3-4/D3-5/D3-8) against a live stack —
   * not product fallbacks.
   */
  enableTestHooks?: boolean;
}

/**
 * Live link diagnostics — the production observability readout for the
 * host→server link (spec/12 ## Observability, ## Host → server disconnect).
 * Surfaced over the host control UDS (`patch doctor`) so the offline-buffer
 * and link state are inspectable on the RUNNING host, not only in-process
 * under the test hook. NOT a fallback: it reports real state, never fabricates.
 */
export interface ServerLinkDiagnostics {
  /** Whether the link is currently authed/online. */
  online: boolean;
  /** Total events queued in the offline buffer across all chats. */
  bufferSize: number;
  /** Transcript events in the outbox the server has not yet acknowledged. */
  outboxOwed: number;
  /** Per-chat configured cap (DEFAULT_BUFFER_PER_CHAT in production). */
  bufferMaxPerChat: number;
  /**
   * Epoch ms the link has been down since: the last time it was lost, or when
   * the host started if it has not yet connected. `null` while online. How a
   * surface on this host tells "briefly reconnecting" from "server lost".
   */
  offlineSince: number | null;
}

export interface ServerLink {
  /** Begin connecting (and auto-reconnecting). Returns immediately. */
  start(): void;
  /** Queue an outbound event — sent now if authed, buffered otherwise. */
  send(event: WireEvent): void;
  /** Whether the link is currently authed/online. */
  isOnline(): boolean;
  /** Stop reconnecting and close any open socket. */
  close(): Promise<void>;
  /**
   * Live diagnostics readout (always available, never gated). Backs the
   * host control-UDS `/internal/diag/link` route consumed by `patch doctor`
   * and the offline/reconnect e2e checks against the running app (spec/12
   * D3-4/D3-5). Reports the real online flag + offline buffer occupancy.
   */
  diagnostics(): ServerLinkDiagnostics;
  /**
   * Drop the currently-open socket WITHOUT stopping the host or its
   * reconnect loop — the real spec/12 "Host → server disconnect" path where
   * the host process stays alive while the upstream link goes down. Marks
   * the link offline (so subsequent emits buffer), notifies `onDisconnected`,
   * and lets the normal backoff reconnect fire. Available on the live host
   * (control-UDS `/internal/diag/drop-link`) so the link-drop scenario is
   * exercisable end-to-end against the running app, not only in tests. Returns
   * true if a live socket was dropped.
   */
  dropLink(): boolean;
  /**
   * Diagnostic: push `count` synthetic outbound events for a single `chatId`
   * into the offline buffer, exercising the spec/12 bounded-buffer path
   * (10k/chat cap, drop-oldest, logged warn) on the LIVE host. The events are
   * pushed through the exact same `EventBuffer.push` the real outbound emit
   * path uses, so the cap/drop/warn behaviour observed here is the production
   * behaviour — not a simulation. Available on the running host over the
   * control UDS (`/internal/diag/flood-buffer`) so D3-5 is verifiable
   * end-to-end against the running app, where an organic rate-limited event
   * flood is infeasible. Returns the buffer's total size after the push. NOT a
   * fallback: it only writes to the real buffer and reports its real state.
   */
  floodBuffer(chatId: string, count: number): number;
  /**
   * TEST HOOK (gated by `enableTestHooks`). Alias of `dropLink()` retained for
   * the encoded TD3 in-process tests. Throws if the hook gate is not enabled.
   */
  severForTest(): boolean;
  /**
   * TEST HOOK (gated by `enableTestHooks`). Alias of `diagnostics().bufferSize`
   * retained for the encoded TD3 in-process tests. Throws if the hook gate is
   * not enabled.
   */
  bufferSizeForTest(): number;
}

interface ServerLinkHelloFrame {
  type: 'hello';
  clientType: 'host';
  clientVersion: string;
  clientGitSha?: string;
  clientBuiltAt?: string;
  auth: string;
  hostProof?: HostProof;
  protocol: number;
  outboxEpoch: string;
}

/** How long a clean close may wait for the server's answer before the socket is dropped. */
export const CLOSE_GRACE_MS = 1_000;

export function createServerLink(opts: ServerLinkOptions): ServerLink {
  const log = opts.logger;
  const schedule = opts.backoffSchedule ?? BACKOFF_SCHEDULE_MS;
  // The host side of permessage-deflate. A replay leaves THIS end, so
  // compressing here is what actually shrinks what crosses the wire; the
  // server's own option only governs the server->surface hop. `ws` offers
  // the extension by default from a client, but spelling it out pins the
  // same thresholds and keeps the memory bounded on both ends.
  const wsFactory =
    opts.wsFactory ??
    ((url: string) =>
      new WebSocket(url, {
        ...(opts.dialHeaders ? { headers: opts.dialHeaders(url) } : {}),
        perMessageDeflate: {
          threshold: 8 * 1024,
          concurrencyLimit: 10,
          zlibDeflateOptions: { level: 6, memLevel: 7, windowBits: 14 },
          clientNoContextTakeover: true,
          serverNoContextTakeover: true,
        },
      }));
  const buffer = new EventBuffer({
    ...(opts.bufferMaxPerChat !== undefined ? { maxPerChat: opts.bufferMaxPerChat } : {}),
    ...(opts.bufferMaxGlobal !== undefined ? { maxGlobal: opts.bufferMaxGlobal } : {}),
    onDrop: (drop) => {
      log.warn(drop, 'server-link: dropped oldest events (buffer cap reached)');
    },
  });

  const dialTimeoutMs = opts.dialTimeoutMs ?? DIAL_TIMEOUT_MS;
  const heartbeatIntervalMs = opts.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
  const heartbeatMissesAllowed = Math.max(
    1,
    opts.heartbeatMissesAllowed ?? DEFAULT_HEARTBEAT_MISSES_ALLOWED,
  );

  let ws: WebSocket | undefined;
  let online = false;
  // Inbox positions are applied one at a time, in the order the server sent them.
  let inboxChain: Promise<void> = Promise.resolve();
  // Down since the host started until the first auth.ok, then since each loss.
  let offlineSince: number | null = Date.now();
  let stopped = false;
  let attempt = 0;
  // Until when redials stay fast after the server's going-away notice (0 = none).
  let restartingUntil = 0;
  let refusedAsTooOld = false;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;

  function backoffMs(): number {
    const idx = Math.min(attempt, schedule.length - 1);
    return schedule[idx] ?? schedule[schedule.length - 1] ?? 30_000;
  }

  /** A `chat.state` says how much of the server's inbox the host had applied when it made it. */
  function stamped(event: WireEvent): WireEvent {
    const inboxApplied = event.type === 'chat.state' ? opts.inbox.stamp() : undefined;
    return inboxApplied ? ({ ...event, inboxApplied } as WireEvent) : event;
  }

  function rawSend(event: WireEvent): void {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(encode(event));
  }

  function flushBuffer(): void {
    for (const ev of buffer.drain()) rawSend(ev);
  }

  /** Send one outbox entry. */
  function sendOutboxEntry(position: number, event: WireEvent): void {
    rawSend({ type: 'host.outbox', position, event: event as never });
  }

  /**
   * Send now, on the open socket. A transcript event still goes through the
   * outbox, so nothing handed to the link's callbacks can bypass it.
   */
  function sendNow(event: WireEvent): void {
    event = stamped(event);
    if (isOutboxEvent(event)) {
      sendOutboxEntry(opts.outbox.append(event), event);
      return;
    }
    rawSend(event);
  }

  /** After `auth.ok`: everything the server has not acknowledged, in order. */
  function flushOutbox(): void {
    const owed = [...opts.outbox.pending()];
    if (owed.length > 0) {
      log.info({ owed: owed.length, from: owed[0]!.position }, 'server-link: resending the outbox');
    }
    for (const { position, event } of owed) sendOutboxEntry(position, event);
  }

  /**
   * Apply one inbox position (spec/02 § Host inbox): once, in order, and only
   * then remember it and say so. A position already applied (the server sent it
   * again because it had not heard the acknowledgement) is only acknowledged.
   */
  function receiveInbox(socket: WebSocket, frame: HostInboxEvent): void {
    inboxChain = inboxChain.then(() =>
      applyInbox(socket, frame).catch((err: unknown) => {
        // Remembering the position failed (a full disk): not acknowledged, so the
        // server sends it again. The chain goes on, or no later message would apply.
        log.error(
          { err, position: frame.position },
          'server-link: an inbox position could not be recorded; not acknowledging it',
        );
      }),
    );
  }

  async function applyInbox(socket: WebSocket, frame: HostInboxEvent): Promise<void> {
    if (ws !== socket) return;
    opts.inbox.begin(frame.epoch);
    if (frame.position > opts.inbox.through()) {
      let inner: WireEvent;
      try {
        const decoded = decodeCompat(JSON.stringify(frame.event));
        if (!decoded.ok) {
          throw new Error(`an event type this host does not know: ${decoded.type}`);
        }
        inner = decoded.event;
      } catch (err) {
        // Not acknowledged: acknowledging a frame that was not applied would
        // lose it for good. The server sends it again, and says so each time.
        log.error(
          { err, position: frame.position, type: frame.event.type },
          'server-link: an inbox message cannot be read; not applying or acknowledging it',
        );
        return;
      }
      try {
        await opts.onFrame?.(inner, sendNow);
      } catch (err) {
        // The handler reports a refused message to the chat itself; what reaches
        // here is a bug, and the message is still not to be applied again.
        log.error(
          { err, position: frame.position, type: inner.type },
          'server-link: inbox handler threw',
        );
      }
      opts.inbox.applied(frame.position);
      // The state the change made, said again now that the position counts as applied (or refused).
      if (personFieldOf(inner)) opts.onPersonChangeApplied?.(inner);
    }
    rawSend({ type: 'host.inbox_ack', epoch: frame.epoch, through: opts.inbox.through() });
  }

  function stopHeartbeat(): void {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = undefined;
    }
  }

  /**
   * Standard `ws` liveness pattern: a pong (even one the library answers
   * automatically on the OTHER end) flips `isAlive` back to true; each tick
   * that finds it still false means nothing has been heard since the PREVIOUS
   * ping, so the socket is terminated rather than merely closed — `terminate`
   * drops the connection immediately instead of attempting the close
   * handshake a half-open socket will never complete. The existing 'close'
   * handler does the rest (marks offline, fires `onDisconnected`, schedules
   * the normal backoff reconnect).
   */
  function startHeartbeat(socket: WebSocket): void {
    stopHeartbeat();
    let missed = 0;
    let awaiting = false;
    let lastTick = Date.now();
    socket.on('pong', () => {
      awaiting = false;
      missed = 0;
    });
    heartbeatTimer = setInterval(() => {
      const now = Date.now();
      const ranLate = now - lastTick > 2 * heartbeatIntervalMs;
      lastTick = now;
      if (ranLate) {
        // This process stalled: a pong may be sitting unread, so the silence is ours.
        awaiting = false;
        missed = 0;
      }
      if (awaiting) {
        missed += 1;
        if (missed >= heartbeatMissesAllowed) {
          log.warn(
            { missed },
            'server-link: no pong after repeated pings; terminating stale socket',
          );
          socket.terminate();
          return;
        }
        log.warn({ missed }, 'server-link: pong late; host may be under load');
      }
      awaiting = true;
      socket.ping();
    }, heartbeatIntervalMs);
    heartbeatTimer.unref?.();
  }

  function scheduleReconnect(): void {
    if (stopped) return;
    let wait = backoffMs();
    if (restartingUntil > Date.now()) wait = RESTART_RETRY_MS;
    else restartingUntil = 0;
    if (refusedAsTooOld) wait = Math.max(wait, CLIENT_TOO_OLD_RETRY_MS);
    attempt += 1;
    log.info({ wait, attempt }, 'server-link: scheduling reconnect');
    reconnectTimer = setTimeout(connect, wait);
  }

  function connect(): void {
    // Unreachable in practice: `connect` is only invoked from `start()`
    // (which just set `stopped = false`) or as a `scheduleReconnect` timer
    // callback, and `close()` always `clearTimeout`s any pending reconnect
    // timer before setting `stopped = true` — so a scheduled `connect` can
    // never actually fire with `stopped` true. Kept as a defensive guard in
    // case a future refactor drops that invariant.
    /* v8 ignore next */
    if (stopped) return;
    reconnectTimer = undefined;
    let socket: WebSocket;
    try {
      socket = wsFactory(typeof opts.url === 'function' ? opts.url() : opts.url);
    } catch (err) {
      if (err instanceof ServerAddressRefused) {
        // Nothing but a change to this host's own configuration, which takes a
        // restart, makes the address diallable: the link stays down.
        log.error({ err }, 'server-link: not dialling the server');
        return;
      }
      log.error({ err }, 'server-link: failed to construct WebSocket');
      scheduleReconnect();
      return;
    }
    ws = socket;
    const dialDeadline = setTimeout(() => {
      log.warn({ dialTimeoutMs }, 'server-link: the server did not answer the dial; dropping it');
      socket.terminate();
    }, dialTimeoutMs);

    socket.on('open', () => {
      const proof = opts.hostProof?.();
      const hello: ServerLinkHelloFrame = {
        type: 'hello',
        clientType: 'host',
        clientVersion: opts.clientVersion,
        ...(opts.clientGitSha ? { clientGitSha: opts.clientGitSha } : {}),
        ...(opts.clientBuiltAt ? { clientBuiltAt: opts.clientBuiltAt } : {}),
        auth: typeof opts.daemonKey === 'function' ? opts.daemonKey() : opts.daemonKey,
        ...(proof ? { hostProof: proof } : {}),
        protocol: WIRE_PROTOCOL_VERSION,
        outboxEpoch: opts.outbox.epoch(),
      };
      socket.send(JSON.stringify(hello));
      log.info('server-link: sent host hello, awaiting auth.ok');
      startHeartbeat(socket);
    });

    socket.on('message', (raw: WebSocket.RawData) => {
      let event: WireEvent;
      try {
        const text = Buffer.isBuffer(raw)
          ? raw.toString('utf8')
          : Array.isArray(raw)
            ? Buffer.concat(raw).toString('utf8')
            : Buffer.from(raw as ArrayBuffer).toString('utf8');
        // `decodeCompat`, not `decode`: hosts OTA their host on their own
        // schedule and routinely lag the server, so this reader can be OLDER
        // than its sender (spec/03 § Forward compatibility). A field the server
        // added must not make the host drop the frame carrying it. Genuine
        // malformation still throws and is still logged and dropped.
        const result = decodeCompat(text);
        if (!result.ok) {
          if (!compatSeen.has(result.type)) {
            compatSeen.add(result.type);
            log.warn(
              { type: result.type },
              'server-link: dropping an event type this host does not know — it is behind the server',
            );
          }
          return;
        }
        if (result.tolerated.length > 0) {
          log.debug(
            { fields: result.tolerated },
            'server-link: ignored fields from a newer server',
          );
        }
        event = result.event;
      } catch (err) {
        if (err instanceof WireDecodeError) {
          if (!online) {
            // Nothing after this can authenticate the link: without `auth.ok`
            // the socket stays open, never online, and never reconnects —
            // which is how the Mac host sat unreachable for twenty minutes on
            // 2026-09-30 while its chats read as `daemon_unavailable`.
            log.error(
              { err },
              'server-link: cannot read the server greeting — this host is behind the server',
            );
            opts.onGreetingUnreadable?.(err);
            socket.close();
            return;
          }
          log.warn({ err }, 'server-link: decode failed');
          return;
        }
        throw err;
      }

      // The server confirms the hello with `auth.ok`. That transitions us
      // online: reset backoff, flush the offline buffer, notify the host.
      if (!online && event.type === 'auth.ok') {
        if (event.protocol < MIN_SERVER_PROTOCOL) {
          // Say so and keep trying, so the link comes up the moment the server is updated.
          log.error(
            { serverProtocol: event.protocol, required: MIN_SERVER_PROTOCOL },
            'server-link: this server is older than this host supports; update the server',
          );
          socket.close();
          return;
        }
        clearTimeout(dialDeadline);
        online = true;
        offlineSince = null;
        attempt = 0;
        restartingUntil = 0;
        refusedAsTooOld = false;
        log.info('server-link: authenticated (auth.ok)');
        flushOutbox();
        flushBuffer();
        opts.onAuthed?.(sendNow, event);
        return;
      }
      if (event.type === 'host.inbox') {
        receiveInbox(socket, event);
        return;
      }
      if (event.type === 'host.outbox_ack') {
        opts.outbox.ack(event.through);
        return;
      }
      // `host.online` is server-emitted bookkeeping; nothing to do here.
      // One frame the host cannot handle is that frame's failure, logged with
      // its type. Left to escape (a throw from the socket emitter, or the async
      // handler's rejection) it exits the host and every chat on it.
      const failed = (err: unknown): void => {
        log.error(
          { err, type: event.type },
          'server-link: handling a frame from the server failed',
        );
      };
      try {
        const done = opts.onFrame?.(event, sendNow);
        if (done instanceof Promise) done.catch(failed);
      } catch (err) {
        failed(err);
      }
    });

    socket.on('close', (code: number, reason: Buffer) => {
      clearTimeout(dialDeadline);
      const wasOnline = online;
      online = false;
      if (wasOnline) offlineSince = Date.now();
      // Guard matches the `ws` clear just below: a STALE close from a socket
      // already superseded by a newer one must not tear down the newer
      // socket's own heartbeat timer.
      if (ws === socket) stopHeartbeat();
      if (ws === socket) ws = undefined;
      const drop = classifyDrop(code);
      log.warn(
        { code, reason: reason.toString('utf8'), cause: drop.cause },
        `server-link: socket closed: ${describeDrop(drop)}`,
      );
      if (wasOnline) opts.onDisconnected?.(drop);
      // The server said it is going away: dial at once instead of entering the
      // backoff, then keep a short flat retry until it is back.
      if (code === CLOSE_SERVER_RESTARTING && !stopped) {
        restartingUntil = Date.now() + RESTART_WINDOW_MS;
        attempt = 0;
        const into = restartingVersion(reason.toString('utf8'));
        log.info({ into }, 'server-link: server is restarting; reconnecting now');
        opts.onServerRestarting?.(into);
        connect();
        return;
      }
      if (code === CLOSE_CLIENT_TOO_OLD) {
        refusedAsTooOld = true;
        opts.onClientTooOld?.(reason.toString('utf8'));
      }
      scheduleReconnect();
    });

    socket.on('error', (err: Error) => {
      log.warn({ err: err.message }, 'server-link: socket error');
      // 'close' fires after 'error'; reconnect is scheduled there.
    });
  }

  return {
    start(): void {
      stopped = false;
      attempt = 0;
      connect();
    },
    send(event: WireEvent): void {
      event = stamped(event);
      const open = online && ws !== undefined && ws.readyState === WebSocket.OPEN;
      if (isOutboxEvent(event)) {
        // Throws if it cannot be written: not logged is not sent.
        const position = opts.outbox.append(event);
        // Offline, the outbox already holds it for the reconnect.
        if (open) sendOutboxEntry(position, event);
        return;
      }
      // `online` stays true until the socket's `close` event, but a socket that
      // is already closing no longer writes: buffer for the reconnect.
      if (open) {
        rawSend(event);
      } else {
        buffer.push(event);
      }
    },
    isOnline(): boolean {
      return online;
    },
    diagnostics(): ServerLinkDiagnostics {
      return {
        online,
        bufferSize: buffer.size(),
        outboxOwed: opts.outbox.pending().length,
        bufferMaxPerChat: opts.bufferMaxPerChat ?? DEFAULT_BUFFER_PER_CHAT,
        offlineSince: online ? null : (offlineSince ?? Date.now()),
      };
    },
    dropLink(): boolean {
      const socket = ws;
      if (!socket || socket.readyState === WebSocket.CLOSED) return false;
      // The real spec/12 "Host → server disconnect" path: mark offline +
      // notify, but DO NOT set `stopped`, so the existing 'close' handler
      // schedules a reconnect. The host stays alive; subsequent emits buffer
      // until reconnect.
      const wasOnline = online;
      online = false;
      if (wasOnline) offlineSince = Date.now();
      if (wasOnline) {
        opts.onDisconnected?.({ at: Date.now(), cause: 'unexplained', code: 1000 });
      }
      socket.close();
      return true;
    },
    floodBuffer(chatId: string, count: number): number {
      // Push synthetic events for `chatId` through the SAME EventBuffer.push
      // the live outbound path uses, so the 10k cap / drop-oldest / warn fires
      // exactly as in production. These never reach the wire (they're dropped
      // on flush like any buffered event would be once the cap is hit), and the
      // synthetic shape carries `chatId` so per-chat bounding applies.
      for (let i = 0; i < count; i++) {
        buffer.push({
          type: 'chat.state',
          chatId,
          lastUpdated: i,
        } as WireEvent);
      }
      return buffer.size();
    },
    severForTest(): boolean {
      if (!opts.enableTestHooks) {
        throw new Error('severForTest: test hooks not enabled (enableTestHooks is false)');
      }
      return this.dropLink();
    },
    bufferSizeForTest(): number {
      if (!opts.enableTestHooks) {
        throw new Error('bufferSizeForTest: test hooks not enabled (enableTestHooks is false)');
      }
      return buffer.size();
    },
    async close(): Promise<void> {
      stopped = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = undefined;
      }
      stopHeartbeat();
      online = false;
      const socket = ws;
      ws = undefined;
      if (socket && socket.readyState !== WebSocket.CLOSED) {
        await new Promise<void>((resolve) => {
          socket.once('close', () => resolve());
          socket.close();
          // A server that is itself going down (the same deploy) may never
          // answer the close handshake; `ws` would wait 30 s for it.
          const force = setTimeout(() => socket.terminate(), CLOSE_GRACE_MS);
          force.unref();
          socket.once('close', () => clearTimeout(force));
        });
      }
    },
  };
}
