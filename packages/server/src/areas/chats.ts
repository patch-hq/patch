import type { FastifyInstance } from 'fastify';
import type { BuildOptions } from '../app.js';
import { createHostBlobRelay, registerBlobRoutes } from '../blob-routes.js';
import { registerContextRoutes } from '../context-routes.js';
import { registerChatContinueRoutes } from '../chat-continue-routes.js';
import { registerChatQueryRoutes } from '../chat-query-routes.js';
import { registerChatRoutes } from '../chat-routes/index.js';
import { registerChatSearchRoutes } from '../chat-search-routes.js';
import { sendExpoData } from '../notifications/expo.js';
import { startReadMarkPush } from '../read-marks-push.js';
import { registerReadMarkRoutes } from '../read-marks-routes.js';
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
  const { log, registry, accountDir, idGenerator, chatState, chatLogStore, hostLink } = core;
  const { hub, settings, drafts, artifacts } = deps;
  registerChatRoutes(app, {
    artifactsDir: artifacts.artifactsDir,
    continueChat: (chatId, surfaceId) => hub.forwardContinue(chatId, surfaceId),
    logger: log.child({ component: 'chat-routes' }),
    registry,
    hostLink,
    roster: core.store.roster,
    chatState: core.chatState,
    records: core.store.records,
    composerDrafts: drafts.composerDrafts,
    composerAttachments: drafts.composerAttachments,
    attachmentsDir: drafts.attachmentsDir,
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
    chatState,
    chatLogStore,
    composerDrafts: drafts.composerDrafts,
    composerAttachments: drafts.composerAttachments,
    attachmentsDir: drafts.attachmentsDir,
  });
  chatState.onSectionsMoved(
    (moved) => void hub.sendToAll({ type: 'chats.moved', count: moved.length }),
  );
  registerReadMarkRoutes(app, {
    registry,
    roster: core.store.roster,
    chatState,
    chatLogStore,
    readMarks: core.readMarks,
    notificationLog: core.notificationLog,
  });
  // A read on one surface wakes the phones that did not make it, so a put-away phone's list and ready chip follow.
  const stopReadMarkPush = startReadMarkPush({
    readMarks: core.readMarks,
    phones: () => {
      const account = registry.getAccount();
      return account ? registry.listPushTokenRecords(account.accountId) : [];
    },
    sendData: opts.sendPushData ?? ((tokens, data) => sendExpoData(tokens, data)),
    logger: log.child({ component: 'read-marks' }),
  });
  app.addHook('onClose', async () => stopReadMarkPush());
  registerChatSearchRoutes(app, {
    registry,
    hostLink,
    chatState,
    chatLogStore,
  });
  // Where a tool-output body comes from once a reader opens that row of a replay.
  const blobDeps = {
    logger: log.child({ component: 'blob-routes' }),
    roster: core.store.roster,
    hostLink,
    records: core.store.records,
    idGenerator,
  };
  const hostBlobs = createHostBlobRelay(blobDeps);
  registerBlobRoutes(app, blobDeps, hostBlobs);
  // What a chat's agent was handed, and the text of the files in it, relayed from the host.
  registerContextRoutes(app, {
    registry,
    roster: core.store.roster,
    records: core.store.records,
    hostLink,
    relay: hostBlobs,
  });
  // Provider switch, move, and a session that is gone.
  registerChatContinueRoutes(app, {
    logger: log.child({ component: 'chat-continue-routes' }),
    accountDir,
    registry,
    hostLink,
    roster: core.store.roster,
    records: core.store.records,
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
