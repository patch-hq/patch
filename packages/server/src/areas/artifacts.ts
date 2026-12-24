import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { artifactsDirOf } from '../account-data.js';
import { loadLinkSecret } from '../artifact-links.js';
import { ArtifactLive, pageMessage } from '../artifact-live.js';
import { latestArtifacts } from '../chat-routes/artifacts.js';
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
  /** The data of open pages, and what is done on them. */
  live: ArtifactLive;
  /** Sends what waits on a chat's Pads and pages; called when the user messages that chat. */
  sendPending: (chatId: string) => Promise<void>;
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
  const liveLog = log.child({ component: 'artifact-live' });
  const live = new ArtifactLive({
    artifactsDir,
    deliver: async (chatId, artifactId, given) => {
      const page = (await latestArtifacts(core.store.records, chatId)).get(artifactId);
      if (!page) throw new Error(`no published page ${artifactId} in chat ${chatId}`);
      return hostLink.send('artifact-bridge', {
        type: 'chat.input',
        chatId,
        message: pageMessage(page, given),
        localId: idGenerator(),
        source: { kind: 'view', viewId: artifactId, name: page.title },
      });
    },
    onError: (err, chatId, artifactId) =>
      liveLog.error({ err, chatId, artifactId }, 'could not hand on what was done on the page'),
  });
  app.addHook('onReady', async () => live.resume());
  app.addHook('onClose', async () => live.stop());
  registerArtifactRoutes(app, {
    live,
    logger: log.child({ component: 'artifacts' }),
    hostLink,
    artifactsDir,
    linkSecret,
  });
  const captures = new CaptureStore(join(accountDir, 'captures'));
  registerCaptureRoutes(app, { store: captures });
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
    roster: core.store.roster,
    idGenerator,
    viewsDir: process.env['PATCH_VIEWS_DIR'] ?? join(accountDir, 'views'),
    enabled: () => settings.current().experimentalViews,
  });
  return {
    artifactsDir,
    live,
    sendPending: async (chatId) => {
      await pads.sendPendingFor(chatId);
      await live.sendWaiting(chatId);
    },
  };
}
