import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { oneLine } from '@patch/wire';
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
  /** A message about a page, from Patch, into the chat that made it. */
  const tell = async (
    chatId: string,
    artifactId: string,
    message: (page: { title: string; path: string }) => string,
    /** The Send's own id; absent when Patch says it. */
    sendId?: string,
    byAgent = false,
  ): Promise<boolean> => {
    const page = (await latestArtifacts(core.store.records, chatId)).get(artifactId);
    if (!page) throw new Error(`no published page ${artifactId} in chat ${chatId}`);
    return hostLink.send('artifact-bridge', {
      type: 'chat.input',
      chatId,
      message: message({ title: oneLine(page.title), path: oneLine(page.path) }),
      localId: sendId ?? idGenerator(),
      ...(sendId === undefined || byAgent ? { origin: 'machine' } : {}),
      source: { kind: 'view', viewId: artifactId, name: page.title },
    });
  };
  const live = new ArtifactLive({
    artifactsDir,
    // A Send repeated because its answer was lost is the same message.
    deliver: (chatId, artifactId, action, byAgent) =>
      tell(
        chatId,
        artifactId,
        (p) => pageMessage(p, action, byAgent),
        `page:${artifactId}:${action.id}`,
        byAgent,
      ),
    tellBroken: (chatId, artifactId, why) =>
      tell(
        chatId,
        artifactId,
        (p) => `[Page] "${p.title}" (${p.path}) still shows its last good data: ${oneLine(why)}`,
      ),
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
    voiceTrustedDevices: () => settings.current().voiceTrustedDevices,
  });
  const captures = new CaptureStore(join(accountDir, 'captures'));
  registerCaptureRoutes(app, { store: captures });
  registerPadRoutes(app, {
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
  return { artifactsDir, library, live };
}
