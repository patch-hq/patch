import {
  CLIENT_TOO_OLD_REASON,
  AUTH_CLOSE_REASONS,
  CLOSE_AUTH_FAILED,
  CLOSE_CLIENT_TOO_OLD,
  DEVICE_PROOF_PROTOCOL,
  encode,
  MIN_SURFACE_PROTOCOL,
  WIRE_PROTOCOL_VERSION,
  type WireEvent,
} from '@patch/wire';
import {
  CredentialExpiredError,
  isDeviceSurfaceKind,
  verifySurfaceCredential,
  type SurfaceCredentialClaims,
} from '@patch/auth';
import type { Logger } from 'pino';
import type WebSocket from 'ws';
import {
  serverClose,
  type ConnectedSurface,
  type SurfaceConnections,
} from '../areas/connections.js';
import { mayPut } from '../caller/caller.js';
import { connectionUnproved, type ProofRegistry, type Prove } from '../caller/device-proof.js';
import type { PresenceTracker } from '../presence.js';
import type { Registry } from '../registry.js';
import { sendGreeting, type GreetingDeps } from './greeting.js';
import { HOST_CONN, type HostHello } from './host-hello.js';
import { noteSeen } from './note-seen.js';
import type { TooOldLog } from './too-old-log.js';

export interface HelloGateDeps extends GreetingDeps {
  logger: Logger;
  registry: Pick<
    Registry,
    'getAccount' | 'surfaceCredentialRefusal' | 'surfaceKindOf' | 'recordDevice' | 'touchSurface'
  > &
    ProofRegistry;
  presence: Pick<PresenceTracker, 'online'>;
  connections: Pick<SurfaceConnections, 'addConn'>;
  hostHello: Pick<HostHello, 'hello'>;
  tooOld: TooOldLog;
  /** Override clock for tests (returns unix seconds). */
  nowSec?: () => number;
}

/** What a surface is told as its credential runs out: it renews it and keeps its pairing. */
export function expiredFrame(): string {
  return encode({
    type: 'auth.expired',
    reason: AUTH_CLOSE_REASONS.expired,
    protocol: WIRE_PROTOCOL_VERSION,
  });
}

/**
 * Authenticate a connection's first frame. Resolves to the new surface, to
 * `HOST_CONN` when the client is a host, or to null once the socket is closed.
 */
export async function authenticate(
  deps: HelloGateDeps,
  socket: WebSocket,
  hello: Extract<WireEvent, { type: 'hello' }>,
  log: Logger,
  prove: Prove,
): Promise<ConnectedSurface | typeof HOST_CONN | null> {
  const account = deps.registry.getAccount();
  if (!account) {
    log.warn({}, 'hello rejected: no account bootstrapped');
    socket.send(encode({ type: 'auth.revoked', reason: 'no account' }));
    serverClose(socket, CLOSE_AUTH_FAILED, 'no account');
    return null;
  }
  if (!hello.auth) {
    log.warn({}, 'hello rejected: missing auth token');
    socket.send(encode({ type: 'auth.revoked', reason: 'missing auth' }));
    serverClose(socket, CLOSE_AUTH_FAILED, 'missing auth');
    return null;
  }

  const nowSec = deps.nowSec ? deps.nowSec() : Math.floor(Date.now() / 1000);

  if (hello.clientType === 'host') {
    return deps.hostHello.hello(socket, hello, account, nowSec, log);
  }

  let claims: SurfaceCredentialClaims;
  try {
    const signed = await verifySurfaceCredential(hello.auth, {
      userPublicKey: account.userPublicKey,
      now: nowSec,
    });
    claims = { ...signed, surface_kind: deps.registry.surfaceKindOf(signed) };
  } catch (err) {
    // An expired credential is transient: the surface refreshes it and keeps its
    // pairing. `auth.revoked` would make it wipe the pairing, so it is reserved
    // for genuine revocations and tampered or forged credentials.
    if (err instanceof CredentialExpiredError) {
      log.warn(
        { err: err.message, clientType: hello.clientType, clientVersion: hello.clientVersion },
        'hello rejected: credential expired',
      );
      // The protocol says this server renews it (spec/10 § Renewal).
      socket.send(expiredFrame());
      serverClose(socket, CLOSE_AUTH_FAILED, AUTH_CLOSE_REASONS.expired);
      return null;
    }
    // Name the client: the crypto error alone cannot say which surface holds the dead credential.
    log.warn(
      {
        err: (err as Error).message,
        clientType: hello.clientType,
        clientVersion: hello.clientVersion,
      },
      'hello rejected: bad credential',
    );
    socket.send(encode({ type: 'auth.revoked', reason: 'invalid credential' }));
    serverClose(socket, CLOSE_AUTH_FAILED, 'invalid credential');
    return null;
  }

  // Hardware with endpoints of its own (`/device/control`) has no account socket.
  if (!mayPut({ surfaceKind: claims.surface_kind, surfaceId: claims.surface_id }, 'hello')) {
    log.warn(
      { surfaceId: claims.surface_id, surfaceKind: claims.surface_kind },
      'hello rejected: hardware credential',
    );
    socket.send(encode({ type: 'auth.revoked', reason: 'invalid credential' }));
    serverClose(socket, CLOSE_AUTH_FAILED, 'invalid credential');
    return null;
  }

  const { auth: credential, protocol } = hello;
  const unproved = await connectionUnproved(deps.registry, claims, { credential, protocol }, prove);
  if (unproved) log.warn({ surfaceId: claims.surface_id }, 'hello without proof of its device key');
  const tooOld = (why: string): null => {
    deps.tooOld.note(claims.surface_id, log, {
      surfaceId: claims.surface_id,
      clientType: hello.clientType,
      clientVersion: hello.clientVersion,
      why,
    });
    serverClose(socket, CLOSE_CLIENT_TOO_OLD, CLIENT_TOO_OLD_REASON);
    return null;
  };

  // After the wait for the proof, so a sign-in ended meanwhile is refused.
  const refusal = deps.registry.surfaceCredentialRefusal(claims);
  if (refusal) {
    log.warn({ surfaceId: claims.surface_id, refusal }, 'hello rejected: revoked');
    // The reason is what the signed-out screen is titled from (`signedOutTitle`).
    const [reason, close] =
      refusal === 'superseded'
        ? ['surface merged into the same device', 'superseded']
        : ['surface revoked', 'revoked'];
    socket.send(encode({ type: 'auth.revoked', reason }));
    serverClose(socket, CLOSE_AUTH_FAILED, close);
    return null;
  }

  // A screen with no proof has no rights, and is not told its token is dead, which would make it drop
  // the token: its page may be an older server's, and reloads as too old, or its clock not yet set.
  const surface = { surfaceKind: claims.surface_kind, surfaceId: claims.surface_id, unproved };
  if (!mayPut(surface, 'hello')) {
    if (protocol < DEVICE_PROOF_PROTOCOL) return tooOld('it cannot prove its device key');
    serverClose(socket, CLOSE_AUTH_FAILED, AUTH_CLOSE_REASONS.error);
    return null;
  }

  // Every surface states who it is each connect, so a device paired before devices
  // had an identity gets one here, by the same path as a new one.
  if (!isDeviceSurfaceKind(claims.surface_kind)) {
    if (hello.deviceId === undefined || hello.deviceName === undefined) {
      return tooOld('no device identity');
    }
    // One that has not shown its key may be a copy, whose name and id are not the device's.
    const holder = unproved
      ? undefined
      : deps.registry.recordDevice(claims.surface_id, hello.deviceId, hello.deviceName);
    if (holder !== undefined) {
      log.warn(
        { surfaceId: claims.surface_id, holder },
        'device id already held by another sign-in: that one is kept',
      );
    }
  }

  if (hello.protocol < MIN_SURFACE_PROTOCOL) {
    return tooOld(`protocol ${hello.protocol} is below ${MIN_SURFACE_PROTOCOL}`);
  }

  // The desktop app signs in as a web surface; what it declares on every connect is the
  // installed shell's version, which a browser has none of. It is the desktop app wherever
  // a call names it (spec/07 § Surface names).
  const surfaceKind = (
    claims.surface_kind === 'web' && hello.clientNativeVersion ? 'desktop' : claims.surface_kind
  ) as ConnectedSurface['surfaceKind'];
  const conn: ConnectedSurface = {
    socket,
    accountId: account.accountId,
    surfaceId: claims.surface_id,
    surfaceKind,
    protocol,
    unproved,
    expiresAt: claims.exp ?? null,
    watchedChats: new Set(),
  };
  deps.connections.addConn(conn);
  noteSeen(deps, claims.surface_id);
  // The only moment a client states its build, so `GET /api/version` can report what each device runs.
  deps.presence.online(account.accountId, claims.surface_id, conn.surfaceKind, Date.now(), {
    version: hello.clientVersion,
    ...(hello.clientGitSha ? { gitSha: hello.clientGitSha } : {}),
    ...(hello.clientBuiltAt ? { builtAt: hello.clientBuiltAt } : {}),
    ...(hello.clientNativeVersion ? { nativeVersion: hello.clientNativeVersion } : {}),
  });

  log.info(
    {
      accountId: account.accountId,
      surfaceId: claims.surface_id,
      surfaceKind,
    },
    'ws authed',
  );
  sendGreeting(deps, socket, account.accountId, claims.surface_id);
  return conn;
}
