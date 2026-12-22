import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { artifactsDirOf } from '../account-data.js';
import { loadLinkSecret } from '../artifact-links.js';
import { registerArtifactRoutes } from '../artifacts.js';
import { CaptureStore, registerCaptureRoutes } from '../captures.js';
import { registerPadRoutes } from '../pads/routes.js';
import type { SharedSettingsService } from '../shared-settings/index.js';
import { registerViewRoutes } from '../views/routes.js';
import { configuredPublicUrl } from '../public-url.js';
import type { CoreArea } from './core.js';

export interface ArtifactsArea {
  /** Where published pages live. */
  artifactsDir: string;
  /** Sends the pending changes on a chat's Pads; called when the user messages that chat. */
  sendPendingPads: (chatId: string) => Promise<void>;
}

/**
 * Pages and design spaces an agent puts in front of the user: the host
 * publishes a page over the link and the server serves it from an unguessable
 * URL in an opaque origin; pads are spaces the agent starts and the user edits;
 * views are lasting screens the agent keeps current and the user marks.
 */
export function buildArtifactsArea(
  app: FastifyInstance,
  core: CoreArea,
  settings: SharedSettingsService,
): ArtifactsArea {
  const { log, registry, accountDir, idGenerator, hostLink } = core;
  const artifactsDir = artifactsDirOf(accountDir);
  const linkSecret = loadLinkSecret(core.secrets);
  registerArtifactRoutes(app, {
    logger: log.child({ component: 'artifacts' }),
    hostLink,
    registry,
    artifactsDir,
    linkSecret,
  });
  const captures = new CaptureStore(join(accountDir, 'captures'));
  registerCaptureRoutes(app, { registry, store: captures });
  const pads = registerPadRoutes(app, {
    captures,
    logger: log.child({ component: 'pads' }),
    hostLink,
    registry,
    roster: core.store.roster,
    idGenerator,
    publicUrl: configuredPublicUrl,
    padsDir: process.env['PATCH_PADS_DIR'] ?? join(accountDir, 'pads'),
    linkSecret,
  });
  registerViewRoutes(app, {
    logger: log.child({ component: 'views' }),
    hostLink,
    registry,
    roster: core.store.roster,
    idGenerator,
    viewsDir: process.env['PATCH_VIEWS_DIR'] ?? join(accountDir, 'views'),
    enabled: () => settings.current().experimentalViews,
  });
  return { artifactsDir, sendPendingPads: pads.sendPendingFor };
}
