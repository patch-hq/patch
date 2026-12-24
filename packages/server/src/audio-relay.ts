// Cross-host audio relay (spec/07 § Voice is a per-host capability, spec/03 §
// Audio relay over the host link).
//
// A chat's voice runs on its own host, but a host is never itself internet-
// reachable — it only dials OUT to the server (spec/01 § WebSocket hub, spec/10
// § Host registration). So every frame of a session is carried over the
// outbound link the host already holds, multiplexed by `sessionId`
// (`patch.audio_relay.*` — see events.ts for the full lifecycle). The host on
// the other end bridges those frames to its own loopback audio WSS.
//
// NO FALLBACK: a session this server never minted a route for, or a host that
// is offline, is refused with a specific `audio.error` before any audio is
// accepted — never silently pointed at the wrong host's pipeline (E1-d3's
// own `session_not_found` discipline, extended one hop). A bridge
// that fails to connect on the host's own end is refused the same way,
// carried back as `patch.audio_relay.error`.

import type { RefuseAway } from './host-away-refusal.js';
import { allowFrames, signedIn } from './edge/index.js';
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
  private readonly routes = new Map<
    string,
    { hostId: string; surfaceId: string; timer: NodeJS.Timeout }
  >();

  record(sessionId: string, hostId: string, surfaceId: string): void {
    const timer = setTimeout(() => this.routes.delete(sessionId), AUDIO_SESSION_ROUTE_TTL_MS);
    timer.unref();
    this.routes.set(sessionId, { hostId, surfaceId, timer });
  }

  /** The host a session was minted for, or undefined for an id this server never minted (or has since expired). */
  hostFor(sessionId: string): string | undefined {
    return this.routes.get(sessionId)?.hostId;
  }

  /** Who a session was minted for. */
  surfaceFor(sessionId: string): string | undefined {
    return this.routes.get(sessionId)?.surfaceId;
  }

  /** Drop every session minted for this surface: none can be opened again. */
  forget(surfaceId: string): void {
    for (const [sessionId, route] of this.routes) {
      if (route.surfaceId !== surfaceId) continue;
      clearTimeout(route.timer);
      this.routes.delete(sessionId);
    }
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
  refuseAway: RefuseAway;
  /**
   * Text the host should speak as soon as this session starts (a device
   * announcement, device-control.ts). Taken once; sent to the host as an
   * `audio.speak` frame right after the device's own `audio.session_start`.
   */
  takeSpeech?: (sessionId: string) => string | undefined;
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

/** How long a tunnelled session may wait for the host's `ready` before it is refused. Under the surface's 15s connect watchdog so the specific error lands first. */
export const AUDIO_RELAY_READY_TIMEOUT_MS = 8_000;

/** Live voice calls: surface audio sockets currently open on this server. */
export interface AudioCalls {
  active(): number;
  /** The surface was removed: end its calls, open or only minted. */
  end(surfaceId: string): void;
}

export function registerAudioRelayRoute(app: FastifyInstance, deps: AudioRelayDeps): AudioCalls {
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
    {
      socket: RelaySocket;
      hostId: string;
      surfaceId: string | undefined;
      readyTimer: ReturnType<typeof setTimeout> | null;
    }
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
      surfaceId: deps.router.surfaceFor(sessionId),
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
        sendAudioError(socket, 'host_unreachable', deps.refuseAway(hostId).message);
        return;
      }
      // One call, one socket: a second one for the same session would take its audio.
      if (tunnelled.has(sessionId)) {
        deps.logger.warn({ sessionId, hostId }, 'audio relay: session already connected; refusing');
        sendAudioError(
          socket,
          'session_not_found',
          `voice session already connected: ${sessionId}`,
        );
        return;
      }
      // The session id is this socket's credential, and it named a live session.
      allowFrames(socket, 'audio');
      signedIn(req.peer);
      const speech = deps.takeSpeech?.(sessionId);
      const speakFrame =
        speech === undefined
          ? undefined
          : JSON.stringify({ type: 'audio.speak', sessionId, text: speech });
      relayTunnelled(socket, sessionId, hostId, speakFrame);
    },
  );
  return {
    active: () => {
      let n = 0;
      for (const [s, at] of open) if (isLive(s, at)) n++;
      return n;
    },
    end: (surfaceId) => {
      deps.router.forget(surfaceId);
      for (const [sessionId, entry] of tunnelled) {
        if (entry.surfaceId !== surfaceId) continue;
        clearReady(entry);
        tunnelled.delete(sessionId);
        sendToHost(entry.hostId, {
          type: 'patch.audio_relay.close',
          sessionId,
          code: 1008,
          reason: 'device removed',
        } as PatchAudioRelayCloseEvent);
        entry.socket.close(1008, 'device removed');
      }
    },
  };
}
