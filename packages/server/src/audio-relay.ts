// Cross-host audio relay (spec/07 § Voice is a per-host capability, spec/03 §
// Audio relay over the host link).
//
// A chat's voice runs on its own host, but a host is never itself internet-
// reachable — it only dials OUT to the server (spec/01 § WebSocket hub, spec/10
// § Host registration) — so a surface reaching the server for a chat that
// lives on any other host has nowhere to send its audio WSS directly, UNLESS
// that host has separately declared a reachable address
// (`host.host.audioRelayHost`). Two paths out of here, in priority order:
//
//   1. DIRECT (optimisation): the host declared an `audioRelayHost` — true by
//      default only for a host co-located with the server (loopback), or
//      any host an operator has explicitly pointed at a reachable address
//      (e.g. a Tailscale name). Dial it and pipe bytes both ways verbatim.
//   2. TUNNELLED (default for everyone else, needs nothing declared): carry
//      every frame over the SAME outbound link the host already holds to
//      this server, multiplexed by `sessionId`
//      (`patch.audio_relay.*` — see events.ts for the full lifecycle). The
//      host on the other end bridges those frames to its own LOCAL audio
//      WSS, so `audio/server.ts` runs completely unmodified regardless of
//      which path carried the bytes to it.
//
// NO FALLBACK: a session this server never minted a route for, or a host that
// is offline, is refused with a specific `audio.error` before any audio is
// accepted — never silently pointed at the wrong host's pipeline (E1-d3's
// own `session_not_found` discipline, extended one hop). A tunnelled bridge
// that fails to connect on the host's own end is refused the same way,
// carried back as `patch.audio_relay.error`.

import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import WebSocket from 'ws';
import { CLOSE_MALFORMED_FRAME, closeAsRelayed } from '@patch/wire';
import type { PatchAudioRelayCloseEvent, PatchAudioRelayFrameEvent, WireEvent } from '@patch/wire';
import type { HostLink } from './host-link.js';

/** Matches `voice/token.ts`'s VOICE_TOKEN_TTL_MS — a route outlives the token that named it, never the other way round. */
export const AUDIO_SESSION_ROUTE_TTL_MS = 5 * 60_000;

/**
 * `sessionId → hostId`, recorded when `POST /api/voice/token` mints a
 * session and consulted when that session's WSS actually connects. Mirrors
 * `cross-host.ts`'s `relayRoutes` map: the only place that knows where a bare
 * id belongs is whoever resolved it in the first place.
 */
export class AudioSessionRouter {
  private readonly routes = new Map<string, { hostId: string; timer: NodeJS.Timeout }>();

  record(sessionId: string, hostId: string): void {
    const timer = setTimeout(() => this.routes.delete(sessionId), AUDIO_SESSION_ROUTE_TTL_MS);
    timer.unref();
    this.routes.set(sessionId, { hostId, timer });
  }

  /** The host a session was minted for, or undefined for an id this server never minted (or has since expired). */
  hostFor(sessionId: string): string | undefined {
    return this.routes.get(sessionId)?.hostId;
  }

  /** Test/shutdown cleanup. */
  clear(): void {
    for (const route of this.routes.values()) clearTimeout(route.timer);
    this.routes.clear();
  }
}

export interface AudioRelayDeps {
  logger: Logger;
  router: AudioSessionRouter;
  hostLink: Pick<HostLink, 'isOnline' | 'sendTo' | 'onEvent' | 'onHostStatus'>;
  /** `WsHub.audioRelayHost` — where the server can reach a host's own audio WSS DIRECTLY, if it has declared one. Absent is normal; the tunnelled path needs nothing declared. */
  audioRelayHostFor: (hostId: string) => string | undefined;
  /**
   * Text the host should speak as soon as this session starts (a device
   * announcement, device-control.ts). Taken once; sent to the host as an
   * `audio.speak` frame right after the device's own `audio.session_start`.
   */
  takeSpeech?: (sessionId: string) => string | undefined;
  /** Test seam: substitute the upstream WebSocket client (direct-dial path only). */
  wsCtor?: new (url: string) => WebSocket;
  /** Test seams for the liveness check (defaults AUDIO_HEARTBEAT_MS / AUDIO_STALE_MS). */
  heartbeatMs?: number;
  staleMs?: number;
}

/** Surface id this relay uses when addressing frames through `hostLink.sendTo` — it is not a real surface, just the bridge's own identity for buffering. */
const AUDIO_RELAY_BRIDGE_SURFACE_ID = 'audio-relay-bridge';

/** Minimal shape both a real `ws` socket and Fastify's wrapped one satisfy. */
interface RelaySocket {
  readyState: number;
  send(data: string | Buffer, cb?: (err?: Error) => void): void;
  close(code?: number, reason?: string): void;
  on(event: 'message', handler: (data: Buffer, isBinary: boolean) => void): void;
  on(event: 'close', handler: (code: number, reason: Buffer) => void): void;
  on(event: 'error', handler: (err: Error) => void): void;
  on(event: 'open', handler: () => void): void;
  on(event: 'pong', handler: () => void): void;
  ping?(): void;
  terminate?(): void;
}

/** How often each surface socket is pinged; a socket that has not answered (or sent audio) within STALE_MS is dead. */
export const AUDIO_HEARTBEAT_MS = 20_000;
export const AUDIO_STALE_MS = 60_000;

/** A WebSocket close reason is capped at 123 BYTES (not chars); `ws` throws past it. Cut on a code point. */
function closeReason(message: string): string {
  let out = '';
  let bytes = 0;
  for (const ch of message) {
    const n = Buffer.byteLength(ch);
    if (bytes + n > 123) break;
    out += ch;
    bytes += n;
  }
  return out;
}

function sendAudioError(socket: RelaySocket, code: string, message: string): void {
  try {
    socket.send(JSON.stringify({ type: 'audio.error', code, message }));
  } catch {
    /* socket already gone — the close() right after is what actually matters */
  }
  socket.close(CLOSE_MALFORMED_FRAME, closeReason(message));
}

/** Pipe every frame from `a` to `b` verbatim (binary stays binary, text stays text) once `b` is open. */
function pipeOnceOpen(a: RelaySocket, b: RelaySocket, afterFirst?: string): void {
  // The surface sends `audio.session_start` the instant its own WSS opens
  // (`audioSession.ts`) — before this relay's own upstream leg has finished
  // its own handshake to the host, which is now a real network hop rather
  // than the same box. Dropping frames that arrive during that gap would
  // silently lose the one frame the whole session depends on, so anything
  // that arrives before `b` is open is queued and flushed in order once it is.
  const pending: Array<{ data: Buffer | string; isBinary: boolean }> = [];
  let open = b.readyState === WebSocket.OPEN;
  if (!open) {
    b.on('open', () => {
      open = true;
      for (const m of pending) b.send(m.isBinary ? m.data : m.data.toString('utf8'));
      pending.length = 0;
    });
  }
  let extra = afterFirst;
  a.on('message', (data, isBinary) => {
    const frames: Array<{ data: Buffer | string; isBinary: boolean }> = [{ data, isBinary }];
    if (extra !== undefined) {
      frames.push({ data: extra, isBinary: false });
      extra = undefined;
    }
    for (const f of frames) {
      if (!open) {
        pending.push(f);
        continue;
      }
      if (b.readyState !== WebSocket.OPEN) return;
      b.send(f.isBinary ? f.data : f.data.toString('utf8'));
    }
  });
}

/** How long a tunnelled session may wait for the host's `ready` before it is refused. Under the surface's 15s connect watchdog so the specific error lands first. */
export const AUDIO_RELAY_READY_TIMEOUT_MS = 8_000;

/** Live voice calls: surface audio sockets currently open on this server. */
export interface AudioCalls {
  active(): number;
}

export function registerAudioRelayRoute(app: FastifyInstance, deps: AudioRelayDeps): AudioCalls {
  const WsCtor = deps.wsCtor ?? WebSocket;
  /** socket → last time it proved alive (opened, sent a frame, or answered a ping). */
  const open = new Map<RelaySocket, number>();
  const staleMs = deps.staleMs ?? AUDIO_STALE_MS;
  const isLive = (s: RelaySocket, at: number): boolean =>
    s.readyState === WebSocket.OPEN && Date.now() - at < staleMs;
  // A half-dead socket (phone lost network, laptop slept) never emits 'close', and
  // would otherwise count as an open call and hold self-update for hours.
  const heartbeat = setInterval(() => {
    for (const [s, at] of open) {
      if (s.readyState !== WebSocket.OPEN || Date.now() - at >= staleMs) {
        open.delete(s);
        s.terminate?.();
        continue;
      }
      s.ping?.();
    }
  }, deps.heartbeatMs ?? AUDIO_HEARTBEAT_MS);
  heartbeat.unref();

  /** sessionId → the tunnelled session's surface-facing socket + owning host, for as long as the bridge is open. */
  const tunnelled = new Map<
    string,
    { socket: RelaySocket; hostId: string; readyTimer: ReturnType<typeof setTimeout> | null }
  >();
  const clearReady = (entry: { readyTimer: ReturnType<typeof setTimeout> | null }): void => {
    if (entry.readyTimer !== null) clearTimeout(entry.readyTimer);
    entry.readyTimer = null;
  };

  const sendToHost = (hostId: string, event: WireEvent): void => {
    deps.hostLink.sendTo(hostId, AUDIO_RELAY_BRIDGE_SURFACE_ID, event);
  };

  const unsubEvent = deps.hostLink.onEvent((event, fromHostId) => {
    if (fromHostId === null) return;
    if (
      event.type !== 'patch.audio_relay.ready' &&
      event.type !== 'patch.audio_relay.frame' &&
      event.type !== 'patch.audio_relay.close' &&
      event.type !== 'patch.audio_relay.error'
    ) {
      return;
    }
    const entry = tunnelled.get(event.sessionId);
    if (!entry || entry.hostId !== fromHostId) return;
    if (event.type === 'patch.audio_relay.ready') {
      clearReady(entry);
      return;
    }
    if (event.type === 'patch.audio_relay.frame') {
      const data = Buffer.from(event.data, 'base64');
      entry.socket.send(event.binary ? data : data.toString('utf8'));
      return;
    }
    clearReady(entry);
    tunnelled.delete(event.sessionId);
    if (event.type === 'patch.audio_relay.error') {
      deps.logger.warn(
        { sessionId: event.sessionId, hostId: fromHostId, message: event.message },
        'audio relay: tunnelled bridge failed on the host end',
      );
      sendAudioError(entry.socket, 'host_unreachable', `could not reach ${fromHostId}'s audio WSS`);
      return;
    }
    closeAsRelayed(entry.socket, event.code, event.reason);
  });

  // A host carrying one or more tunnelled sessions drops: each is refused
  // loudly rather than left open against a host that will never answer it —
  // same discipline as the pre-connection isOnline() check, for mid-session.
  const unsubStatus = deps.hostLink.onHostStatus((hostId, status) => {
    if (status !== 'offline') return;
    for (const [sessionId, entry] of tunnelled) {
      if (entry.hostId !== hostId) continue;
      clearReady(entry);
      tunnelled.delete(sessionId);
      sendAudioError(entry.socket, 'host_unreachable', `${hostId} went offline mid-session`);
    }
  });

  app.addHook('onClose', async () => {
    clearInterval(heartbeat);
    unsubEvent();
    unsubStatus();
    for (const entry of tunnelled.values()) clearReady(entry);
    tunnelled.clear();
  });

  function relayTunnelled(
    socket: RelaySocket,
    sessionId: string,
    hostId: string,
    afterFirst?: string,
  ): void {
    const entry = {
      socket,
      hostId,
      readyTimer: null as ReturnType<typeof setTimeout> | null,
    };
    tunnelled.set(sessionId, entry);
    // An "online" host whose link is half-open (a Mac that slept) swallows the
    // open frame and never answers. Say so by name instead of leaving the
    // surface to hit its own generic connect timeout.
    entry.readyTimer = setTimeout(() => {
      entry.readyTimer = null;
      if (!tunnelled.delete(sessionId)) return;
      deps.logger.warn(
        { sessionId, hostId, afterMs: AUDIO_RELAY_READY_TIMEOUT_MS },
        'audio relay: host did not confirm the tunnelled session in time',
      );
      sendToHost(hostId, {
        type: 'patch.audio_relay.close',
        sessionId,
        code: 1001,
        reason: 'the host did not confirm the session in time',
      } as PatchAudioRelayCloseEvent);
      sendAudioError(
        socket,
        'host_unreachable',
        `${hostId} is online but did not answer the call setup within ${AUDIO_RELAY_READY_TIMEOUT_MS / 1000}s`,
      );
    }, AUDIO_RELAY_READY_TIMEOUT_MS);
    entry.readyTimer.unref();
    let extra = afterFirst;
    const forward = (data: Buffer, isBinary: boolean): void => {
      sendToHost(hostId, {
        type: 'patch.audio_relay.frame',
        sessionId,
        data: data.toString('base64'),
        binary: isBinary,
      } as PatchAudioRelayFrameEvent);
    };
    socket.on('message', (data, isBinary) => {
      forward(data, isBinary);
      if (extra !== undefined) {
        forward(Buffer.from(extra, 'utf8'), false);
        extra = undefined;
      }
    });
    // The surface's close goes across as it is (a hang-up, a pause), so the
    // host's audio server sees the same close a direct connection would.
    const closeTunnel = (code: number, reason: string): void => {
      clearReady(entry);
      if (!tunnelled.delete(sessionId)) return;
      sendToHost(hostId, {
        type: 'patch.audio_relay.close',
        sessionId,
        code,
        reason,
      } as PatchAudioRelayCloseEvent);
    };
    socket.on('close', (code, reason) => closeTunnel(code, reason.toString('utf8')));
    socket.on('error', () => closeTunnel(1006, ''));
    sendToHost(hostId, { type: 'patch.audio_relay.open', sessionId });
  }

  app.get<{ Params: { sessionId: string } }>(
    '/audio/:sessionId',
    { websocket: true },
    (socket: RelaySocket, req) => {
      open.set(socket, Date.now());
      const seen = (): void => {
        if (open.has(socket)) open.set(socket, Date.now());
      };
      socket.on('message', seen);
      socket.on('pong', seen);
      socket.on('close', () => open.delete(socket));
      socket.on('error', () => open.delete(socket));
      const sessionId = req.params.sessionId;
      const hostId = deps.router.hostFor(sessionId);
      if (!hostId) {
        deps.logger.warn({ sessionId }, 'audio relay: no route for this session; refusing');
        sendAudioError(socket, 'session_not_found', `no voice session: ${sessionId}`);
        return;
      }
      if (!deps.hostLink.isOnline(hostId)) {
        deps.logger.warn({ sessionId, hostId }, 'audio relay: owning host is offline; refusing');
        sendAudioError(socket, 'host_unreachable', `${hostId} is offline`);
        return;
      }
      const speech = deps.takeSpeech?.(sessionId);
      const speakFrame =
        speech === undefined
          ? undefined
          : JSON.stringify({ type: 'audio.speak', sessionId, text: speech });
      const relayHost = deps.audioRelayHostFor(hostId);
      if (!relayHost) {
        // No direct address declared (the common case — see the module
        // comment's path 2): tunnel the session over this host's existing
        // outbound link instead of refusing it.
        relayTunnelled(socket, sessionId, hostId, speakFrame);
        return;
      }
      const upstream = new WsCtor(`ws://${relayHost}/audio/${sessionId}`) as unknown as RelaySocket;
      let upstreamOpen = false;
      upstream.on('open', () => {
        upstreamOpen = true;
      });
      upstream.on('error', (err) => {
        deps.logger.warn(
          { sessionId, hostId, relayHost, err: err.message },
          'audio relay: upstream connection failed',
        );
        if (!upstreamOpen) {
          sendAudioError(socket, 'host_unreachable', `could not reach ${hostId}'s audio WSS`);
        } else {
          socket.close(CLOSE_MALFORMED_FRAME, 'upstream audio connection failed');
        }
      });
      // Each side's close reaches the other as it was (an `ended_by_agent` stays one).
      upstream.on('close', (code, reason) => closeAsRelayed(socket, code, reason.toString('utf8')));
      socket.on('close', (code, reason) => closeAsRelayed(upstream, code, reason.toString('utf8')));
      socket.on('error', () => upstream.close());
      pipeOnceOpen(socket, upstream, speakFrame);
      pipeOnceOpen(upstream, socket);
    },
  );
  return {
    active: () => {
      let n = 0;
      for (const [s, at] of open) if (isLive(s, at)) n++;
      return n;
    },
  };
}
