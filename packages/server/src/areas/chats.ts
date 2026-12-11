import type { FastifyInstance } from 'fastify';
import type { BuildOptions } from '../app.js';
import { registerBlobRoutes } from '../blob-routes.js';
import { registerChatContinueRoutes } from '../chat-continue-routes.js';
import { registerChatQueryRoutes } from '../chat-query-routes.js';
import { registerChatRoutes } from '../chat-routes.js';
import { registerChatSearchRoutes } from '../chat-search-routes.js';
import { registerLinkPreviewRoutes } from '../link-preview-routes.js';
import { registerLinkSummaryRoutes } from '../link-summary-routes.js';
import { DEFAULT_SETTINGS } from '../settings.js';
import type { SharedSettingsService } from '../shared-settings.js';
import type { WsHub } from '../ws-hub.js';
import type { ArtifactsArea } from './artifacts.js';
import type { CoreArea } from './core.js';
import type { DraftsArea } from './drafts.js';

/** What a surface does with chats over REST: spawn and manage them, search, read a blob, continue, and open the links in them. */
export function buildChatsArea(
  app: FastifyInstance,
  opts: BuildOptions,
  core: CoreArea,
  deps: {
    hub: WsHub;
    settings: SharedSettingsService;
    drafts: DraftsArea;
    artifacts: ArtifactsArea;
  },
): void {
  const { log, registry, accountDir, idGenerator, chatRegistry, chatLogStore, hostLink } = core;
  const { hub, settings, drafts, artifacts } = deps;
  registerChatRoutes(app, {
    artifactsDir: artifacts.artifactsDir,
    continueChat: (chatId, surfaceId) => hub.forwardContinue(chatId, surfaceId),
    logger: log.child({ component: 'chat-routes' }),
    registry,
    hostLink,
    chatRegistry,
    composerDrafts: drafts.composerDrafts,
    composerAttachments: drafts.composerAttachments,
    attachmentsDir: drafts.attachmentsDir,
    chatLogStore,
    idGenerator,
    accountReport: (hostId, backendId) => hub.accountReport(hostId, backendId),
    hostTakesClear: (hostId) => hub.hostManagerClear(hostId),
    broadcastChatState: (event) => hub.broadcastChatState(event),
    // Read per request so a change in Settings reaches the next spawn.
    defaultModel: () => settings.current().defaultModel ?? DEFAULT_SETTINGS.defaultModel,
    ...(opts.spawnErrorWaitMs !== undefined ? { spawnErrorWaitMs: opts.spawnErrorWaitMs } : {}),
  });
  registerChatQueryRoutes(app, {
    registry,
    hostLink,
    chatRegistry,
    chatLogStore,
    composerDrafts: drafts.composerDrafts,
    composerAttachments: drafts.composerAttachments,
    attachmentsDir: drafts.attachmentsDir,
  });
  chatRegistry.onSectionsMoved((count) => void hub.sendToAll({ type: 'chats.moved', count }));
  registerChatSearchRoutes(app, {
    logger: log.child({ component: 'chat-search-routes' }),
    registry,
    hostLink,
    chatRegistry,
    chatLogStore,
  });
  // Where a tool-output body comes from once a reader opens that row of a replay.
  registerBlobRoutes(app, {
    logger: log.child({ component: 'blob-routes' }),
    chatRegistry,
    hostLink,
    chatLogStore,
    idGenerator,
  });
  // Provider switch, move, and a session that is gone.
  registerChatContinueRoutes(app, {
    logger: log.child({ component: 'chat-continue-routes' }),
    accountDir,
    registry,
    hostLink,
    chatRegistry,
    chatLogStore,
    newChatDrafts: drafts.newChatDrafts,
    idGenerator,
  });
  registerLinkPreviewRoutes(app, {
    logger: log.child({ component: 'link-preview-routes' }),
    registry,
  });
  registerLinkSummaryRoutes(app, {
    logger: log.child({ component: 'link-summary-routes' }),
    registry,
    hostLink,
    idGenerator,
    settings: () => settings.current(),
  });
}
