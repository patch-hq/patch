import type { FastifyInstance } from 'fastify';
import { registerClientCrashRoutes } from '../client-crash-routes.js';
import { IssueFiler } from '../issue-filer.js';
import { registerIssueFilerRoutes } from '../issue-filer-routes.js';
import { RELEASE_REPO } from '../release-channel.js';
import { VERSION } from '../version.js';
import type { Logging } from '../logging.js';
import type { CoreArea } from './core.js';

/** Turns what goes wrong into issues: server errors, a host's failed turns and a phone's crashes are filed, and anything queued when the last process died is filed at start. */
export function buildSupportArea(
  app: FastifyInstance,
  core: CoreArea,
  logging: Logging,
): IssueFiler {
  const { log, registry, serverDir, hostLink } = core;
  const issueFiler = new IssueFiler({
    dataDir: serverDir,
    logger: log.child({ component: 'issue-filer' }),
    repo: process.env.PATCH_ISSUE_REPO ?? RELEASE_REPO,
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
  return issueFiler;
}
