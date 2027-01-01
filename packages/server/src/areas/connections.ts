import type { Logger } from 'pino';
import type WebSocket from 'ws';
import type { SurfaceKind } from '@patch/auth';
import {
  AGENT_ACCESS_PROTOCOL,
  AUTH_CLOSE_REASONS,
  CLOSE_AUTH_FAILED,
  encode,
  type FeedFollow,
  type WireEvent,
} from '@patch/wire';
import { legacyCard } from '@patch/wire/access';
import { sentView, type SentView } from '../caller/sent.js';
import type { PresenceTracker } from '../presence.js';
import { SurfaceCalls } from '../voice/surface-calls.js';

export interface ConnectedSurface {
  socket: WebSocket;
  accountId: string;
  surfaceId: string;
  surfaceKind: SurfaceKind;
  /** The wire protocol the app said in its hello. */
  protocol: number;
  /** Its app is known to prove its device key, and has not on this socket (`caller/device-proof.ts`). */
  unproved?: boolean;
  /** When its credential runs out (unix seconds) and the socket is closed; null for a screen's, which does not. */
  expiresAt: number | null;
  /**
   * Chats this surface is actively watching for *detail-level* events
   * (chat.message / chat.tool_call / chat.tool_result). Populated by
   * `chat.focus_change {chatId}`. State-level events (chat.spawned /
   * chat.state / chat.stopped) are always fanned out per spec/04.
   *
   * A history request adds the chatId too, so a surface that reads a chat's
   * history doesn't have to also `chat.focus_change` first.
   */
  watchedChats: Set<string>;
  /**
   * The chats the device follows on the account feed (`feed.resume` /
   * `feed.follow`, spec/03 § Account feed). Always a subset of
   * `watchedChats`; `chat.focus_change {chatId: null}` drops what the device
   * merely had open, not what it follows. Absent until the device resumes
   * the feed.
   */
  followedChats?: Set<string>;
  /**
   * What a voice-app surface last asked to follow, before the server cut it to the
   * chats it holds a call on, so a follow asked for just ahead of its call is taken
   * up when the call appears.
   */
  wantedFollow?: readonly FeedFollow[];
}

/** Sockets this server closed itself, so a close it hears about can say which side ended it. */
const closedByServer = new WeakSet<WebSocket>();

export function serverClose(socket: WebSocket, code?: number, reason?: string): void {
  closedByServer.add(socket);
  socket.close(code, reason);
}

/** Which side ended a socket: this server, the peer (a close frame), or the transport (none arrived). */
export function closeSide(socket: WebSocket, code: number): 'server' | 'peer' | 'transport' {
  if (closedByServer.has(socket)) return 'server';
  return code === 1006 ? 'transport' : 'peer';
}

/**
 * The surfaces connected right now, and every way of sending to them. It is
 * the one owner of the set; everything that only needs to reach surfaces
 * (notifications, calls, settings, the hub itself) is handed this.
 */
export class SurfaceConnections {
  /**
   * surfaceId → EVERY live socket authed as that surface. A surface can hold
   * more than one connection (the desktop app's extra windows auth with the
   * same credential), so a close removes only the socket that closed, and a
   * send reaches them all.
   */
  private readonly bySurface = new Map<string, Set<ConnectedSurface>>();
  private readonly taps = new Set<(event: WireEvent) => void>();
  private readonly goneHandlers = new Set<(surfaceId: string) => void>();
  /** Which calls each surface holds, for holding a call-only credential to them. */
  readonly surfaceCalls = new SurfaceCalls({ now: () => Date.now() });

  constructor(
    private readonly deps: { logger: Logger; presence: Pick<PresenceTracker, 'offline'> },
  ) {}

  addConn(conn: ConnectedSurface): void {
    const view = sentView(conn);
    if (view || conn.protocol < AGENT_ACCESS_PROTOCOL) this.holdTo(view, conn);
    let conns = this.bySurface.get(conn.surfaceId);
    if (!conns) {
      conns = new Set();
      this.bySurface.set(conn.surfaceId, conns);
    }
    conns.add(conn);
  }

  /**
   * Every send to this socket, from the fan-out, the greeting, a history page or a handler
   * writing to the socket itself, passes `view` (`caller/sent.ts`), so a path that bypasses
   * the methods below is still held to it.
   */
  private holdTo(view: SentView | undefined, conn: ConnectedSurface): void {
    const socket = conn.socket;
    const send = socket.send.bind(socket) as (...args: unknown[]) => void;
    const logger = this.deps.logger;
    (socket as { send: unknown }).send = (data: unknown, ...rest: unknown[]): void => {
      let out: string | null = null;
      let type = 'binary';
      if (typeof data === 'string') {
        try {
          const event = JSON.parse(data) as WireEvent;
          type = String(event.type);
          const seen = view ? view(event, conn) : event;
          out = seen === null ? null : JSON.stringify(this.forProtocol(seen as WireEvent, conn));
        } catch {
          out = null;
        }
      }
      if (out === null) {
        logger.debug({ type, surfaceId: conn.surfaceId }, 'event not sent: outside its view');
        const done = rest.find((a) => typeof a === 'function') as (() => void) | undefined;
        done?.();
        return;
      }
      send(out, ...rest);
    };
  }

  /**
   * An app from before agent access draws a request of Patch's own from `sensitive`: the same card, in the
   * old words. An agent's own tool and a screen card are drawn from the request as they always were.
   */
  private forProtocol(event: WireEvent, { protocol }: ConnectedSurface): WireEvent {
    if (protocol >= AGENT_ACCESS_PROTOCOL || event.type !== 'chat.permission_request') return event;
    const old = event.request.access && legacyCard(event.request.access);
    return old ? { ...event, request: { ...event.request, sensitive: old } } : event;
  }

  /** Remove one socket. Returns true when it was the surface's LAST one. */
  removeConn(conn: ConnectedSurface): boolean {
    const conns = this.bySurface.get(conn.surfaceId);
    conns?.delete(conn);
    if (conns && conns.size > 0) return false;
    this.bySurface.delete(conn.surfaceId);
    for (const handler of this.goneHandlers) handler(conn.surfaceId);
    return conns !== undefined;
  }

  /** Told, from the close of a socket, that a surface has none left: what it was asked will never be answered. */
  onSurfaceGone(handler: (surfaceId: string) => void): () => void {
    this.goneHandlers.add(handler);
    return () => this.goneHandlers.delete(handler);
  }

  *allConns(): Generator<ConnectedSurface> {
    for (const conns of this.bySurface.values()) yield* conns;
  }

  /** Live sockets for one surface (a snapshot — safe to send while iterating). */
  connsFor(surfaceId: string): ConnectedSurface[] {
    const conns = this.bySurface.get(surfaceId);
    return conns ? [...conns] : [];
  }

  connectedSurfaceIds(): string[] {
    return Array.from(this.bySurface.keys());
  }

  listConnectedSurfaces(): { surfaceId: string; accountId: string; surfaceKind: string }[] {
    return Array.from(this.bySurface.values(), (conns) => [...conns][0]!).map((c) => ({
      surfaceId: c.surfaceId,
      accountId: c.accountId,
      surfaceKind: c.surfaceKind,
    }));
  }

  /**
   * Send to every live socket of one surface. False means the surface is
   * genuinely gone (its windows all closed), the only case in which an
   * addressed event may be dropped.
   */
  sendToSurface(surfaceId: string, event: WireEvent): boolean {
    const conns = this.connsFor(surfaceId);
    if (conns.length === 0) return false;
    const wire = encode(event);
    let sent = 0;
    for (const conn of conns) {
      try {
        conn.socket.send(wire);
        sent++;
      } catch (err) {
        this.deps.logger.error(
          { err: (err as Error).message, type: event.type, surfaceId },
          'failed to send addressed event to surface socket',
        );
      }
    }
    return sent > 0;
  }

  /** Send to every surface of one kind, optionally only those `allow` passes. Returns count delivered. */
  sendToKind(
    surfaceKind: string,
    event: WireEvent,
    allow?: (surfaceId: string) => boolean,
  ): number {
    return this.sendWhere(
      (conn) => conn.surfaceKind === surfaceKind && (!allow || allow(conn.surfaceId)),
      event,
    );
  }

  sendToAll(event: WireEvent): number {
    return this.sendWhere(() => true, event);
  }

  /** To the surfaces that have `chatId` open. */
  sendToWatchers(chatId: string, event: WireEvent): number {
    return this.sendWhere((conn) => conn.watchedChats.has(chatId), event);
  }

  /** A failed write is skipped: the caller counts what was delivered. */
  private sendWhere(match: (conn: ConnectedSurface) => boolean, event: WireEvent): number {
    let count = 0;
    const wire = encode(event);
    for (const conn of this.allConns()) {
      if (!match(conn)) continue;
      try {
        conn.socket.send(wire);
        count++;
      } catch {
        // ignore write failures — caller does its own retry/log
      }
    }
    return count;
  }

  /**
   * A revoked surface: tell every window `auth.revoked` and close it. The
   * registry record is the source of truth for revocation; this severs the
   * sockets already open. Returns true if a live connection was found.
   */
  terminateSurface(surfaceId: string, reason = 'surface revoked'): boolean {
    const conns = this.connsFor(surfaceId);
    if (conns.length === 0) return false;
    for (const conn of conns) {
      try {
        conn.socket.send(encode({ type: 'auth.revoked', reason }));
      } catch {
        // ignore — closing anyway
      }
      try {
        serverClose(conn.socket, CLOSE_AUTH_FAILED, reason);
      } catch {
        // ignore — socket may already be gone
      }
    }
    // The close handler removes the surface and its presence; do it now too so
    // a synchronous caller sees the removal.
    this.bySurface.delete(surfaceId);
    this.deps.presence.offline(conns[0]!.accountId, surfaceId);
    return true;
  }

  /**
   * A surface has signed in again: sockets opened with its earlier credential
   * close as a failed check, so a holder dials again and is judged on what it
   * holds now.
   */
  disconnectSurface(surfaceId: string): void {
    const conns = this.connsFor(surfaceId);
    if (conns.length === 0) return;
    for (const conn of conns) {
      serverClose(conn.socket, CLOSE_AUTH_FAILED, AUTH_CLOSE_REASONS.error);
    }
    this.bySurface.delete(surfaceId);
    this.deps.presence.offline(conns[0]!.accountId, surfaceId);
  }

  /** Close every socket (server shutdown) and forget them. */
  closeAll(code: number, reason: string): void {
    for (const conn of this.allConns()) {
      try {
        serverClose(conn.socket, code, reason);
      } catch {
        // ignore — socket already gone
      }
    }
    this.bySurface.clear();
  }

  /** Observe every account-scoped event headed for surfaces. Returns unsub. */
  onBroadcast(tap: (event: WireEvent) => void): () => void {
    this.taps.add(tap);
    return () => this.taps.delete(tap);
  }

  /** Hand an account-scoped event to the taps. */
  tap(event: WireEvent): void {
    for (const tap of this.taps) tap(event);
  }
}
