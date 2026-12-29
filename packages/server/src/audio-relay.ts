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
// The session id only says where a session runs. A socket opens it with its
// first frame, which carries the voice token minted for that session; the host
// checks the token again, and that it is used once.
//
// NO FALLBACK: a session this server never minted a route for, or a host that
// is offline, is refused with a specific `audio.error` before any audio is
// accepted — never silently pointed at the wrong host's pipeline (E1-d3's
// own `session_not_found` discipline, extended one hop). A bridge
// that fails to connect on the host's own end is refused the same way,
// carried back as `patch.audio_relay.error`.

import type { RefuseAway } from './host-away-refusal.js';
import { allowFrames, HANDSHAKE_DEADLINE_MS, signedIn } from './edge/index.js';
import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import WebSocket from 'ws';
import { z } from 'zod';
import { VoiceTokenError, type VoiceTokenClaims } from '@patch/auth';
import { CLOSE_AUTH_FAILED, CLOSE_MALFORMED_FRAME, closeAsRelayed } from '@patch/wire';
import type { PatchAudioRelayCloseEvent, PatchAudioRelayFrameEvent, WireEvent } from '@patch/wire';
import type { AudioSessionRole } from '@patch/wire/audio';
import type { HostLink } from './host-link.js';

/** Matches `voice/token.ts`'s VOICE_TOKEN_TTL_MS — a route outlives the token that named it, never the other way round. */
export const AUDIO_SESSION_ROUTE_TTL_MS = 5 * 60_000;

/** Where a session runs, and who it was minted for. */
export interface AudioSessionRoute {
  hostId: string;
  surfaceId: string;
  /** What the surface asked to open. Absent for a session the server opened on a device, whose own frame says. */
  role?: AudioSessionRole;
}

/** Records how a session is minted, for when that session's WSS connects. */
export type RecordSession = (sessionId: string, route: AudioSessionRoute) => void;

/**
 * `sessionId → its route`, recorded when `POST /api/voice/token` mints a
 * session and consulted when that session's WSS actually connects. Mirrors
 * `cross-host.ts`'s `relayRoutes` map: the only place that knows where a bare
 * id belongs is whoever resolved it in the first place.
 */
export class AudioSessionRouter {
  private readonly routes = new Map<string, AudioSessionRoute & { timer: NodeJS.Timeout }>();

  readonly record: RecordSession = (sessionId, route) => {
    const timer = setTimeout(() => this.routes.delete(sessionId), AUDIO_SESSION_ROUTE_TTL_MS);
    timer.unref();
    this.routes.set(sessionId, { ...route, timer });
  };

  /** Undefined for an id this server never minted (or has since expired). */
  routeFor(sessionId: string): AudioSessionRoute | undefined {
    return this.routes.get(sessionId);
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
  /** Reads a voice token this account signed; throws `VoiceTokenError` for any other, or one that ran out. */
  verifyToken: (token: string) => Promise<Pick<VoiceTokenClaims, 'sessionId' | 'chatId'>>;
  /** A surface's session on this chat opened; what it returns is called once its socket closes. */
  opened?: (surfaceId: string, chatId: string) => () => void;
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
  pause(): void;
  resume(): void;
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

/** Why a socket is refused: the `audio.error` it is sent. */
interface Refusal {
  code: 'auth_failed' | 'token_expired' | 'session_not_found' | 'host_unreachable';
  message: string;
}

function sendAudioError(socket: RelaySocket, code: Refusal['code'], message: string): void {
  try {
    socket.send(JSON.stringify({ type: 'audio.error', code, message }));
  } catch {
    /* socket already gone — the close() right after is what actually matters */
  }
  const unproven = code === 'auth_failed' || code === 'token_expired';
  socket.close(unproven ? CLOSE_AUTH_FAILED : CLOSE_MALFORMED_FRAME, closeReason(message));
}

/** One message off a surface's socket, and whether it is binary. */
type AudioFrame = [data: Buffer, isBinary: boolean];

/** What the server reads of the frame that opens a session; the host reads all of it. */
const SessionStart = z.object({
  type: z.literal('audio.session_start'),
  role: z.string(),
  token: z.string(),
});

/** Undefined for anything but a session start. */
function readStart([data, isBinary]: AudioFrame): z.infer<typeof SessionStart> | undefined {
  if (isBinary) return undefined;
  try {
    return SessionStart.safeParse(JSON.parse(data.toString('utf8'))).data;
  } catch {
    return undefined;
  }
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
      surfaceId: string;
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

  /** Opens the bridge to the session's host; returns what sends the host one frame. */
  function relayTunnelled(
    socket: RelaySocket,
    sessionId: string,
    { hostId, surfaceId }: AudioSessionRoute,
  ): (...frame: AudioFrame) => void {
    const entry = {
      socket,
      hostId,
      surfaceId,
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
    const forward = (...[data, isBinary]: AudioFrame): void => {
      sendToHost(hostId, {
        type: 'patch.audio_relay.frame',
        sessionId,
        data: data.toString('base64'),
        binary: isBinary,
      } as PatchAudioRelayFrameEvent);
    };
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
    return forward;
  }

  /** The chat this first frame opens the session on, or why it does not. */
  async function startOf(
    sessionId: string,
    first: AudioFrame,
  ): Promise<Refusal | Pick<VoiceTokenClaims, 'chatId'>> {
    const unbound = (message: string): Refusal => ({ code: 'auth_failed', message });
    const start = readStart(first);
    if (!start) return unbound('the first frame must be audio.session_start');
    let claims;
    try {
      claims = await deps.verifyToken(start.token);
      if (claims.sessionId !== sessionId) return unbound('the token is for another session');
    } catch (err) {
      const expired = err instanceof VoiceTokenError && err.code === 'expired';
      return { code: expired ? 'token_expired' : 'auth_failed', message: (err as Error).message };
    }
    const role = deps.router.routeFor(sessionId)?.role;
    if (role === undefined || role === start.role) return claims;
    return unbound(`the token was minted for ${role}, not ${start.role}`);
  }

  app.get<{ Params: { sessionId: string } }>(
    '/audio/:sessionId',
    { websocket: true },
    (socket: RelaySocket, req) => {
      const { sessionId } = req.params;
      /** The first frame, and any that came with it: they wait, in order, while its token is checked. */
      const held: AudioFrame[] = [];
      let take = (...frame: AudioFrame): void => {
        held.push(frame);
        if (held.length > 1) return;
        clearTimeout(late);
        // Nothing more is read off the network meanwhile, so what waits is bounded.
        socket.pause();
        void admit(frame).finally(() => socket.resume());
      };
      const refuse = ({ code, message }: Refusal): void => {
        deps.logger.warn({ sessionId, code, message }, 'audio relay: refusing');
        take = () => undefined;
        sendAudioError(socket, code, message);
      };
      const unknown: Refusal = {
        code: 'session_not_found',
        message: `no voice session: ${sessionId}`,
      };
      const late = setTimeout(
        () => refuse({ code: 'auth_failed', message: 'no audio.session_start came' }),
        HANDSHAKE_DEADLINE_MS,
      );
      late.unref();

      const admit = async (first: AudioFrame): Promise<void> => {
        const start = await startOf(sessionId, first);
        if (socket.readyState !== WebSocket.OPEN) return;
        if ('code' in start) return refuse(start);
        // Read once the token is checked: the surface may have been removed meanwhile.
        const route = deps.router.routeFor(sessionId);
        if (!route) return refuse(unknown);
        if (!deps.hostLink.isOnline(route.hostId)) {
          const { message } = deps.refuseAway(route.hostId);
          return refuse({ code: 'host_unreachable', message });
        }
        // One call, one socket: a second one for the same session would take its audio.
        if (tunnelled.has(sessionId)) {
          const message = `voice session already connected: ${sessionId}`;
          return refuse({ code: 'session_not_found', message });
        }
        signedIn(req.peer);
        open.set(socket, Date.now());
        const closed = deps.opened?.(route.surfaceId, start.chatId);
        if (closed) socket.on('close', closed);
        take = relayTunnelled(socket, sessionId, route);
        const text = deps.takeSpeech?.(sessionId);
        if (text !== undefined) {
          const speak = JSON.stringify({ type: 'audio.speak', sessionId, text });
          held.splice(1, 0, [Buffer.from(speak, 'utf8'), false]);
        }
        for (const frame of held.splice(0)) take(...frame);
      };

      const seen = (): void => {
        if (open.has(socket)) open.set(socket, Date.now());
      };
      const gone = (): void => {
        clearTimeout(late);
        open.delete(socket);
      };
      socket.on('message', (data, isBinary) => {
        seen();
        take(data, isBinary);
      });
      socket.on('pong', seen);
      socket.on('close', gone);
      socket.on('error', gone);
      if (!deps.router.routeFor(sessionId)) {
        clearTimeout(late);
        refuse(unknown);
        return;
      }
      // Sized for audio at once: what a surface recorded while dialling can follow its first frame.
      allowFrames(socket, 'audio');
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
