import type { FastifyInstance } from 'fastify';
import { registerClientCrashRoutes } from '../client-crash-routes.js';
import { IssueFiler } from '../issue-filer.js';
import { registerIssueFilerRoutes } from '../issue-filer-routes.js';
import { RELEASE_REPO } from '../release-channel.js';
import type { DeviceLogPuller } from '../device-log-routes.js';
import type { HostFilesClient } from '../host-files-routes.js';
import { registerProblemReportRoutes } from '../problem-report.js';
import type { WsHub } from '../ws-hub.js';
import { VERSION } from '../version.js';
import type { Logging } from '../logging.js';
import type { CoreArea } from './core.js';

/** Turns what goes wrong into issues: server errors, a host's failed turns and a phone's crashes are filed, and anything queued when the last process died is filed at start. */
export function buildSupportArea(
  app: FastifyInstance,
  core: CoreArea,
  logging: Logging,
  deps: { deviceLogs: DeviceLogPuller; hostFiles: HostFilesClient; hub: Pick<WsHub, 'hosts'> },
): IssueFiler {
  const { log, registry, serverDir, hostLink } = core;
  const repo = process.env.PATCH_ISSUE_REPO ?? RELEASE_REPO;
  const issueFiler = new IssueFiler({
    dataDir: serverDir,
    logger: log.child({ component: 'issue-filer' }),
    repo,
    token: process.env.PATCH_ISSUE_GITHUB_TOKEN,
    version: VERSION,
  });
  logging.fileErrorsWith(issueFiler, hostLink);
  app.addHook('onReady', async () => {
    void issueFiler.flush().catch(() => undefined);
  });
  registerIssueFilerRoutes(app, { filer: issueFiler, registry });
  registerClientCrashRoutes(app, {
    logger: log.child({ component: 'client-crash-routes' }),
    registry,
    dataDir: serverDir,
    issueFiler,
  });
  // Report a problem: the reporter files the issue on GitHub themselves; this only collects what they choose.
  registerProblemReportRoutes(app, {
    logger: log.child({ component: 'problem-report' }),
    registry,
    presence: core.presence,
    deviceLogs: deps.deviceLogs,
    hostLog: { registry, hostLink, hostFiles: deps.hostFiles, refuseAway: core.refuseAway },
    hosts: () =>
      deps.hub.hosts().map((h) => ({
        hostId: h.hostId,
        hostName: h.host?.hostName ?? null,
        online: h.online,
        version: h.host?.hostVersion ?? null,
      })),
    repo,
    serverVersion: VERSION,
  });
  return issueFiler;
}
