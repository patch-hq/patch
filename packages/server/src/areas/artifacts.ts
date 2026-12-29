import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { artifactsDirOf } from '../account-data.js';
import { loadLinkSecret } from '../artifact-links.js';
import { ArtifactLibrary } from '../artifact-library.js';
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
  library: ArtifactLibrary;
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
  /** A message about a page, from Patch, into the chat that made it. */
  const tell = async (
    chatId: string,
    artifactId: string,
    message: (page: { title: string; path: string }) => string,
    localId = idGenerator(),
  ): Promise<boolean> => {
    const page = (await latestArtifacts(core.store.records, chatId)).get(artifactId);
    if (!page) throw new Error(`no published page ${artifactId} in chat ${chatId}`);
    return hostLink.send('artifact-bridge', {
      type: 'chat.input',
      chatId,
      message: message(page),
      localId,
      source: { kind: 'view', viewId: artifactId, name: page.title },
    });
  };
  const live = new ArtifactLive({
    artifactsDir,
    // A Send repeated because its answer was lost is the same message.
    deliver: (chatId, artifactId, given) =>
      tell(
        chatId,
        artifactId,
        (p) => pageMessage(p, given),
        given.action && `page:${artifactId}:${given.action.id}`,
      ),
    tellBroken: (chatId, artifactId, why) =>
      tell(
        chatId,
        artifactId,
        (p) => `[Page] "${p.title}" (${p.path}) still shows its last good data: ${why}`,
      ),
    onError: (err, chatId, artifactId) =>
      liveLog.error({ err, chatId, artifactId }, 'could not hand on the state of the page'),
  });
  const library = new ArtifactLibrary(artifactsDir, core.store.records, core.store.roster);
  app.addHook('onClose', async () => library.stop());
  registerArtifactRoutes(app, {
    live,
    library,
    roster: core.store.roster,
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
    library,
    live,
    sendPending: async (chatId) => {
      await pads.sendPendingFor(chatId);
      await live.sendWaiting(chatId);
    },
  };
}
