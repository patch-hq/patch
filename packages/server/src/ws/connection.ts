import {
  CLIENT_TOO_OLD_REASON,
  AUTH_CLOSE_REASONS,
  CLOSE_AUTH_FAILED,
  CLOSE_CLIENT_TOO_OLD,
  CLOSE_MALFORMED_FRAME,
  encode,
  type WireEvent,
} from '@patch/wire';
import type { Prove } from '../caller/device-proof.js';
import type { Logger } from 'pino';
import type WebSocket from 'ws';
import {
  closeSide,
  serverClose,
  type ConnectedSurface,
  type SurfaceConnections,
} from '../areas/connections.js';
import type { PresenceTracker } from '../presence.js';
import { IngressReader } from '../wire-ingress.js';
import { expiredFrame } from './hello.js';
import { HOST_CONN } from './host-hello.js';
import type { SurfaceFrames } from './surface-frames/index.js';
import { sendControlError } from './surface-frames/table.js';
import type { CallRelay } from './call-relay.js';
import type { OpenFiles } from './open-files.js';
import type { TooOldLog } from './too-old-log.js';
import type { DeviceNetworks } from '../device-networks.js';
import {
  allowFrames,
  signedIn,
  CLOSE_PRE_SIGN_IN_OVERFLOW,
  HANDSHAKE_DEADLINE_MS,
  PRE_SIGN_IN_FRAMES,
  type Peer,
} from '../edge/index.js';

const SURFACE_PING_INTERVAL_MS = 15_000;
/** A surface's socket that answers nothing for this long is dead, and dropped. */
const SURFACE_SILENCE_TIMEOUT_MS = 60_000;

export const CLOSE_HELLO_TIMEOUT = 4408;

type ConnState = 'awaiting-hello' | 'authenticating' | 'authed' | 'daemon' | 'closed';

export interface ConnectionDeps {
  logger: Logger;
  connections: Pick<SurfaceConnections, 'removeConn'>;
  /** Told the address of every connection once it has authenticated. */
  networks: Pick<DeviceNetworks, 'seen'>;
  presence: Pick<PresenceTracker, 'offline'>;
  /** Told when a surface's last connection closes, so the hosts holding its calls can drop their lines. */
  calls: Pick<CallRelay, 'surfaceGone'>;
  openFiles: Pick<OpenFiles, 'gone'>;
  /** Authenticate a first frame: the surface, `HOST_CONN` for a host, or null once the socket is closed. */
  authenticate: (
    socket: WebSocket,
    hello: Extract<WireEvent, { type: 'hello' }>,
    log: Logger,
    prove: Prove,
  ) => Promise<ConnectedSurface | typeof HOST_CONN | null>;
  surfaceFrames: Pick<SurfaceFrames, 'handle'>;
  tooOld: TooOldLog;
  /** Hello-frame timeout (override for tests). */
  helloTimeoutMs?: number;
  /** How often a surface's socket is pinged, and how long it may stay silent (override for tests). */
  surfaceKeepalive?: { pingIntervalMs: number; silenceTimeoutMs: number };
  /** Override clock for tests (returns unix seconds). */
  nowSec?: () => number;
}

/** True when a raw first frame is JSON that says it is a hello (so a schema failure means an old client). */
function isHelloShaped(raw: Buffer): boolean {
  try {
    return (JSON.parse(raw.toString('utf8')) as { type?: unknown }).type === 'hello';
  } catch {
    return false;
  }
}

/**
 * A surface's connection can die without a close (a phone that left the
 * network, a laptop that slept): ping it, and drop it once it stops answering.
 * Left open it held every frame sent to it, and read as connected for as long as
 * TCP took to notice, which behind a proxy is never. The same tick calls
 * `onExpired` once the credential the surface signed in with has run out.
 */
function keepSurfaceAlive(
  deps: ConnectionDeps,
  socket: WebSocket,
  conn: ConnectedSurface,
  log: Logger,
  onExpired: () => void,
): void {
  const nowSec = deps.nowSec ?? ((): number => Math.floor(Date.now() / 1000));
  const { pingIntervalMs, silenceTimeoutMs } = deps.surfaceKeepalive ?? {
    pingIntervalMs: SURFACE_PING_INTERVAL_MS,
    silenceTimeoutMs: SURFACE_SILENCE_TIMEOUT_MS,
  };
  let lastAlive = Date.now();
  const alive = (): void => {
    lastAlive = Date.now();
  };
  const timer = setInterval(() => {
    if (conn.expiresAt !== null && nowSec() >= conn.expiresAt) {
      log.info({ surfaceId: conn.surfaceId }, 'surface credential expired; closing its socket');
      clearInterval(timer);
      onExpired();
      return;
    }
    if (Date.now() - lastAlive > silenceTimeoutMs) {
      log.warn(
        { surfaceId: conn.surfaceId, silentMs: Date.now() - lastAlive },
        'surface silent; dropping its socket',
      );
      clearInterval(timer);
      socket.terminate();
      return;
    }
    try {
      socket.ping();
    } catch (err) {
      log.warn({ err: (err as Error).message }, 'surface ping failed');
    }
  }, pingIntervalMs);
  timer.unref();
  socket.on('pong', alive);
  socket.on('message', alive);
  socket.once('close', () => clearInterval(timer));
}

/**
 * One socket from upgrade to close: hello within the timeout, auth, then every
 * frame to the surface table. A host's socket is handed to the host link and
 * this stops reading it.
 *
 * Malformed frame closes 4400, auth failure 4401, a hello this protocol no
 * longer accepts 4426, hello timeout 4408.
 */
export function onConnect(
  deps: ConnectionDeps,
  socket: WebSocket,
  reqId: string,
  peer: Peer,
): void {
  const log = deps.logger.child({ reqId });
  log.info({}, 'ws connect');

  let state: ConnState = 'awaiting-hello';
  let authed: ConnectedSurface | null = null;
  let unseeAddress: (() => void) | null = null;
  const pending: WireEvent[] = [];

  /** Takes the app's answer to the challenge it was sent. */
  let proofGiven: ((signature: string | undefined) => void) | null = null;
  const prove: Prove = (challenge) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('no answer to auth.challenge')),
        HANDSHAKE_DEADLINE_MS,
      );
      proofGiven = (signature) => {
        clearTimeout(timer);
        resolve(signature);
      };
      socket.send(encode({ type: 'auth.challenge', challenge }));
    });

  const helloTimer = setTimeout(() => {
    /* v8 ignore next */
    if (state !== 'awaiting-hello') return;
    log.warn({}, 'ws hello timeout');
    // Not auth.revoked: a client treats that as "wipe credential and re-pair", and a
    // timeout is transient. The close code already says what happened.
    state = 'closed';
    serverClose(socket, CLOSE_HELLO_TIMEOUT, 'hello timeout');
  }, deps.helloTimeoutMs ?? HANDSHAKE_DEADLINE_MS);

  const closeOnce = (code: number, reason: string): void => {
    /* v8 ignore next */
    if (state === 'closed') return;
    state = 'closed';
    try {
      serverClose(socket, code, reason);
    } catch {
      // ignore
    }
  };

  // A surface can be newer than this server: what it added is read past, said once per connection.
  const reader = new IngressReader(log, {});
  socket.on('message', (raw: WebSocket.RawData) => {
    if (state === 'closed') return;
    // A host socket belongs to the host link, which decodes for itself.
    if (state === 'daemon') return;

    const buf = Array.isArray(raw) ? Buffer.concat(raw) : (raw as Buffer);
    let event: WireEvent;
    try {
      const read = reader.read(buf);
      if (read === null) return;
      event = read;
    } catch (err) {
      const reason = (err as Error).message;
      // A first frame that claims to be a hello but fails the schema is a client
      // older than the protocol: tell it to update, not that it is broken.
      if (state === 'awaiting-hello' && isHelloShaped(buf)) {
        deps.tooOld.note('unauthenticated', log, { why: reason });
        closeOnce(CLOSE_CLIENT_TOO_OLD, CLIENT_TOO_OLD_REASON);
        return;
      }
      log.warn({ err: reason }, 'ws decode error');
      // Name the offending field back to the sender: a bare close code looks like an edit that did not save.
      if (authed) {
        try {
          sendControlError(authed, 'bad_client_frame', reason);
        } catch {
          // ignore — closing anyway
        }
      }
      closeOnce(CLOSE_MALFORMED_FRAME, 'malformed frame');
      return;
    }

    if (state === 'awaiting-hello') {
      if (event.type !== 'hello') {
        log.warn({ type: event.type }, 'ws first frame not hello');
        closeOnce(CLOSE_AUTH_FAILED, 'expected hello');
        return;
      }
      clearTimeout(helloTimer);
      state = 'authenticating';
      void deps
        .authenticate(socket, event, log, prove)
        .then((conn) => {
          if (state !== 'authenticating') {
            // The socket closed first, so the close handler missed a surface this hello
            // went on to register: undo it, or the surface reads as online for ever.
            if (conn && conn !== HOST_CONN && deps.connections.removeConn(conn)) {
              deps.presence.offline(conn.accountId, conn.surfaceId);
            }
            return;
          }
          if (!conn) {
            state = 'closed';
            pending.length = 0;
            return;
          }
          unseeAddress = deps.networks.seen(peer);
          signedIn(peer);
          allowFrames(socket, conn === HOST_CONN ? 'host' : 'surface');
          if (conn === HOST_CONN) {
            state = 'daemon';
            pending.length = 0;
            return;
          }
          authed = conn;
          state = 'authed';
          keepSurfaceAlive(deps, socket, conn, log, () => {
            try {
              socket.send(expiredFrame());
            } catch (err) {
              log.warn({ err: (err as Error).message }, 'auth.expired not sent');
            }
            closeOnce(CLOSE_AUTH_FAILED, AUTH_CLOSE_REASONS.expired);
          });
          const drained = pending.splice(0, pending.length);
          for (const buffered of drained) {
            if (state !== 'authed') break;
            deps.surfaceFrames.handle(conn, buffered, log);
          }
        })
        .catch((err: unknown) => {
          log.warn({ err: (err as Error).message }, 'handleHello rejected');
          if (state === 'authenticating') {
            state = 'closed';
            pending.length = 0;
            // Not auth.revoked, for the same reason as the timeout: the close code says auth failed.
            try {
              serverClose(socket, CLOSE_AUTH_FAILED, AUTH_CLOSE_REASONS.error);
            } catch {
              // ignore
            }
          }
        });
      return;
    }

    if (state === 'authenticating') {
      if (event.type === 'auth.proof' && proofGiven) return proofGiven(event.signature);
      if (pending.length >= PRE_SIGN_IN_FRAMES) {
        log.warn({ limit: PRE_SIGN_IN_FRAMES }, 'ws auth-buffer overflow');
        pending.length = 0;
        closeOnce(
          CLOSE_PRE_SIGN_IN_OVERFLOW,
          `more than ${PRE_SIGN_IN_FRAMES} frames before sign-in`,
        );
        return;
      }
      pending.push(event);
      return;
    }

    /* v8 ignore next 5 */
    if (!authed) {
      log.warn({}, 'authed state without conn');
      closeOnce(CLOSE_AUTH_FAILED, 'invariant');
      return;
    }
    deps.surfaceFrames.handle(authed, event, log);
  });

  socket.on('close', (code: number, reasonBuf: Buffer) => {
    const closeInfo = {
      code,
      reason: reasonBuf.toString(),
      closedBy: closeSide(socket, code),
    };
    clearTimeout(helloTimer);
    state = 'closed';
    unseeAddress?.();
    if (authed) {
      const conn = authed;
      const lastForSurface = deps.connections.removeConn(conn);
      deps.openFiles.gone(conn);
      log.info({ surfaceId: conn.surfaceId, lastForSurface, ...closeInfo }, 'ws close');
      // A second window closing must not mark the whole surface offline.
      if (lastForSurface) {
        deps.presence.offline(conn.accountId, conn.surfaceId);
        deps.calls.surfaceGone(conn.surfaceId);
      }
    } else {
      log.info({ ...closeInfo }, 'ws close (pre-auth)');
    }
  });

  socket.on('error', (err: Error) => {
    log.warn({ err: err.message }, 'ws error');
  });
}
