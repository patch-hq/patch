import {
  CLIENT_TOO_OLD_REASON,
  CLOSE_AUTH_FAILED,
  CLOSE_CLIENT_TOO_OLD,
  encode,
  MIN_HOST_PROTOCOL,
  WIRE_PROTOCOL_VERSION,
  type WireEvent,
} from '@patch/wire';
import { verifyDaemonKey } from '@patch/auth';
import type { Logger } from 'pino';
import type WebSocket from 'ws';
import { serverClose } from '../areas/connections.js';
import { hostLockstep, hostStageTarget } from '../host-lockstep.js';
import type { ClientBuildInfo } from '../presence.js';
import type { Registry } from '../registry.js';
import { hostSupport } from '../version-report.js';
import type { HostPresence } from './host-presence.js';
import type { HostReports } from './host-reports.js';

/** Returned by the hello gate when the authenticated client is the host. */
export const HOST_CONN = Symbol('daemon-connection');

export interface HostHelloDeps {
  registry: Pick<Registry, 'getDaemonKey' | 'isDaemonKeySuperseded' | 'isRevoked'>;
  reports: Pick<HostReports, 'roster'>;
  hostPresence: Pick<HostPresence, 'whileReplacing'>;
  /**
   * Bind the host's authenticated socket to the host link. Absent: host hellos
   * are rejected (the in-process test link cannot accept a real socket).
   */
  attachHost?: (socket: WebSocket, hostId: string, opts: { outboxEpoch: string }) => void;
  /** This server's own version, to tell a host on an older build to update. */
  serverVersion?: string;
  /** The host build the update channel currently publishes. */
  publishedHost?: () => { version: string; targets: string[] } | null;
  /** Whether a behind host is told to update on connect (shared `autoUpdateHosts`). Absent: yes. */
  autoUpdateHosts?: () => boolean;
}

/** Hosts that have said hello, with the version each stated (host-lockstep.ts). */
interface ConnectedHost {
  socket: WebSocket;
  version: string;
  log: Logger;
}

/** The hello gate for a host (spec/10 § Host registration). */
export class HostHello {
  private readonly connected = new Map<string, ConnectedHost>();
  /**
   * The host's reported build. Kept after the link drops so the update panel
   * can still name the build that went offline.
   */
  private build: ClientBuildInfo | null = null;
  /** The published host build the last recheck saw; undefined before the first. */
  private lastPublished: string | null | undefined = undefined;

  constructor(private readonly deps: HostHelloDeps) {}

  getBuild(): ClientBuildInfo | null {
    return this.build;
  }

  /**
   * Verify the host's daemonKey against the account key and the registry and, on
   * success, hand its socket to the host link. Only a genuine revocation emits
   * `auth.revoked`, which tells a client to wipe its credential and re-pair; any
   * other failure just closes 4401.
   */
  async hello(
    socket: WebSocket,
    hello: Extract<WireEvent, { type: 'hello' }>,
    account: { accountId: string; userPublicKey: string },
    nowSec: number,
    log: Logger,
  ): Promise<typeof HOST_CONN | null> {
    const { deps } = this;
    if (!deps.attachHost) {
      log.error({}, 'host hello rejected: no attachHost wired');
      serverClose(socket, CLOSE_AUTH_FAILED, 'host link unavailable');
      return null;
    }
    const auth = hello.auth as string;

    let claims;
    try {
      claims = await verifyDaemonKey(auth, { userPublicKey: account.userPublicKey, now: nowSec });
    } catch (err) {
      log.warn({ err: (err as Error).message }, 'host hello rejected: bad daemonKey');
      serverClose(socket, CLOSE_AUTH_FAILED, 'invalid daemonKey');
      return null;
    }

    if (!deps.registry.getDaemonKey(claims.daemon_id)) {
      log.warn({ hostId: claims.daemon_id }, 'host hello rejected: unknown host');
      serverClose(socket, CLOSE_AUTH_FAILED, 'unknown host');
      return null;
    }

    if (deps.registry.isDaemonKeySuperseded(claims.daemon_id, claims.iat)) {
      log.warn({ hostId: claims.daemon_id }, 'host hello rejected: key from an earlier pairing');
      socket.send(encode({ type: 'auth.revoked', reason: 'host key superseded' }));
      serverClose(socket, CLOSE_AUTH_FAILED, 'host key superseded');
      return null;
    }

    if (deps.registry.isRevoked(claims.daemon_id)) {
      log.warn({ hostId: claims.daemon_id }, 'host hello rejected: revoked');
      socket.send(encode({ type: 'auth.revoked', reason: 'host revoked' }));
      serverClose(socket, CLOSE_AUTH_FAILED, 'host revoked');
      return null;
    }

    // There is no second way of talking to a host below the minimum protocol (spec/03 § Host protocol).
    if ((hello.protocol ?? 0) < MIN_HOST_PROTOCOL || hello.outboxEpoch === undefined) {
      log.error(
        { clientVersion: hello.clientVersion, protocol: hello.protocol ?? null },
        'host hello rejected: its protocol is older than this server supports; update the host',
      );
      serverClose(socket, CLOSE_CLIENT_TOO_OLD, CLIENT_TOO_OLD_REASON);
      return null;
    }
    log.info({ hostId: claims.daemon_id, label: claims.label }, 'host authed');

    this.build = {
      version: hello.clientVersion,
      ...(hello.clientGitSha ? { gitSha: hello.clientGitSha } : {}),
      ...(hello.clientBuiltAt ? { builtAt: hello.clientBuiltAt } : {}),
    };

    socket.send(
      encode({
        type: 'auth.ok',
        accountId: account.accountId,
        surfaceId: claims.daemon_id,
        hosts: deps.reports.roster(),
        protocol: WIRE_PROTOCOL_VERSION,
        ...(deps.serverVersion ? { serverVersion: deps.serverVersion } : {}),
      }),
    );

    // Attaching flips the host online and closes any prior host socket. A NEW
    // socket taking over a live one is a restart, not a blip.
    const replaced = this.connected.get(claims.daemon_id)?.socket;
    const attach = (): void =>
      deps.attachHost!(socket, claims.daemon_id, { outboxEpoch: hello.outboxEpoch! });
    if (replaced && replaced !== socket && replaced.readyState === replaced.OPEN) {
      deps.hostPresence.whileReplacing(claims.daemon_id, attach);
    } else {
      attach();
    }
    this.connected.set(claims.daemon_id, { socket, version: hello.clientVersion, log });
    this.bringInStep(socket, claims.daemon_id, hello.clientVersion, log);

    return HOST_CONN;
  }

  /**
   * Re-check every connected host when the published host build changes. A
   * deploy restarts this server before the host build is published, so hosts
   * reconnect while the manifest still names the old one. A target added at the
   * same version counts as a change: a Mac told to update before its artifact
   * landed refuses, and is never told again otherwise.
   */
  recheckVersions(): void {
    const published = this.deps.publishedHost?.() ?? null;
    const key = published
      ? `${published.version} ${[...published.targets].sort().join(',')}`
      : null;
    if (key === this.lastPublished) return;
    this.lastPublished = key;
    for (const [hostId, d] of this.connected) {
      if (d.socket.readyState !== d.socket.OPEN) {
        this.connected.delete(hostId);
        continue;
      }
      this.bringInStep(d.socket, hostId, d.version, d.log);
    }
  }

  /**
   * A host on a different version from this server is a fault, not a state
   * (host-lockstep.ts). Behind with the matching build published: tell it to
   * update. Anything else it cannot fix is logged as an error naming which side is stale.
   */
  private bringInStep(socket: WebSocket, hostId: string, hostVersion: string, log: Logger): void {
    const { serverVersion, publishedHost, autoUpdateHosts } = this.deps;
    if (!serverVersion || !publishedHost) return;
    const publishedVersion = publishedHost()?.version ?? null;
    // A release is mirrored and this server has not restarted into it yet: have the
    // host download it now, so it can swap the moment the server does.
    const stage = hostStageTarget({ serverVersion, hostVersion, publishedVersion });
    if (stage && (!autoUpdateHosts || autoUpdateHosts())) {
      log.info({ hostId, hostVersion, serverVersion, stage }, 'telling host to stage the release');
      socket.send(encode({ type: 'host.stage', hostId, version: stage }));
    }
    const step = hostLockstep({ serverVersion, hostVersion, publishedVersion });
    const ctx = { hostId, hostVersion, serverVersion, publishedVersion };
    switch (step.kind) {
      case 'in-step':
      case 'incomparable':
        return;
      case 'update':
        if (autoUpdateHosts && !autoUpdateHosts()) return;
        // A host inside the supported window still speaks to this server, so it catches
        // up on its own scheduled check, when idle. Forcing it here restarts it mid-chat.
        if (hostSupport(hostVersion).supported) {
          log.info(ctx, 'host is behind the server but supported; it will update when idle');
          return;
        }
        log.warn(ctx, 'host is behind the server; telling it to update');
        socket.send(encode({ type: 'host.update', hostId }));
        return;
      case 'unpublished':
        log.error(
          ctx,
          'host is behind the server and the matching host build is not published — deploy the host',
        );
        return;
      case 'server-behind':
        log.error(ctx, 'host is AHEAD of the server — the server is stale; deploy the server');
        return;
    }
  }
}
