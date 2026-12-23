import { encode, type WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import type { HostLink } from '../../host-link.js';
import type { Registry } from '../../registry.js';
import type { HostReports } from '../host-reports.js';
import type { TerminalRoutes } from '../terminal-routes.js';
import { RELEASE_ON_TRIAL_MESSAGE } from '../../release-trial.js';
import { rows, sendControlError, type FrameTable } from './table.js';

export interface HostFrameDeps {
  registry: Pick<Registry, 'setHostName'>;
  hostLink: Pick<HostLink, 'sendTo'>;
  reports: Pick<HostReports, 'republish'>;
  releaseOnTrial?: () => boolean;
  terminals: Pick<
    TerminalRoutes,
    'openSession' | 'hostOfSession' | 'closeSession' | 'openSearch' | 'takeSearch'
  >;
}

/** Frames a host owns the answer to, relayed to the host they name or the session or search that host runs. */
export function hostFrames(deps: HostFrameDeps): FrameTable {
  /** Terminals and searches are per surface: the host streams back to this surface alone. */
  const addressed = (event: WireEvent, surfaceId: string): WireEvent =>
    ({ ...event, forSurfaceId: surfaceId }) as WireEvent;

  return {
    // The registry, not the host, holds the user-editable name; the host is told too so its CLI agrees.
    'host.rename': (event, conn, log: Logger) => {
      try {
        deps.registry.setHostName(event.hostId, event.hostName);
      } catch (err) {
        sendControlError(conn, 'invalid_frame', (err as Error).message);
        return;
      }
      log.info(
        { hostId: event.hostId, hostName: event.hostName },
        'host renamed (server registry)',
      );
      deps.hostLink.sendTo(event.hostId, conn.surfaceId, event);
      deps.reports.republish(event.hostId);
    },
    ...rows(
      [
        'host.settings',
        'host.component_install',
        'host.backend_install',
        'host.component_remove',
        'host.folder_add',
        'host.folder_remove',
        'host.claude_mcp_save',
        'host.claude_mcp_remove',
        'host.backend_add_account',
        'host.backend_usage_refresh',
        'host.voice_catalog_refresh',
      ],
      (event, conn) => {
        deps.hostLink.sendTo(event.hostId, conn.surfaceId, event);
      },
    ),
    'host.update': (event, conn) => {
      if (deps.releaseOnTrial?.()) {
        sendControlError(conn, 'forbidden', RELEASE_ON_TRIAL_MESSAGE);
        return;
      }
      deps.hostLink.sendTo(event.hostId, conn.surfaceId, event);
    },
    // `open` is the only terminal frame that names a host, so it records the session's host for every later one.
    'patch.terminal.open': (event, conn) => {
      deps.terminals.openSession(event.sessionId, event.hostId, conn.surfaceId);
      deps.hostLink.sendTo(event.hostId, conn.surfaceId, addressed(event, conn.surfaceId));
    },
    'patch.host_search.request': (event, conn) => {
      deps.terminals.openSearch(event.searchId, event.hostId);
      deps.hostLink.sendTo(event.hostId, conn.surfaceId, addressed(event, conn.surfaceId));
    },
    // A search id never opened here, or already finished, has nothing left to cancel.
    'patch.host_search.cancel': (event, conn) => {
      const hostId = deps.terminals.takeSearch(event.searchId);
      if (hostId === undefined) return;
      deps.hostLink.sendTo(hostId, conn.surfaceId, addressed(event, conn.surfaceId));
    },
    'patch.host_search.close': (event, conn) => {
      deps.hostLink.sendTo(event.hostId, conn.surfaceId, addressed(event, conn.surfaceId));
    },
    ...rows(
      [
        'patch.terminal.input',
        'patch.terminal.signal',
        'patch.terminal.resize',
        'patch.terminal.close',
      ],
      (event, conn, log: Logger) => {
        // Routed by session, never to the account-default host: that would deliver a
        // host-A session's keystrokes to host B. An unknown session is refused.
        const hostId = deps.terminals.hostOfSession(event.sessionId);
        if (hostId === undefined) {
          log.warn(
            { type: event.type, sessionId: event.sessionId },
            'terminal frame for a session this server never opened; refusing',
          );
          conn.socket.send(
            encode({
              type: 'patch.terminal.error',
              sessionId: event.sessionId,
              code: 'unknown_session',
              message: `no terminal session ${event.sessionId}`,
            }),
          );
          return;
        }
        if (event.type === 'patch.terminal.close') deps.terminals.closeSession(event.sessionId);
        deps.hostLink.sendTo(hostId, conn.surfaceId, addressed(event, conn.surfaceId));
      },
    ),
  };
}
