import type { FastifyInstance } from 'fastify';
import type { ChatStateEvent } from '@patch/wire';
import type { BuildOptions } from '../app.js';
import { registerBlobRoutes } from '../blob-routes.js';
import { createMediaLinks } from '../media-links.js';
import { HeldSpawnStore } from '../held-spawns.js';
import { loadLinkSecret } from '../artifact-links.js';
import { registerContextRoutes } from '../context-routes.js';
import type { ChatMove } from '../chat-rehome.js';
import { registerChatContinueRoutes } from '../chat-continue-routes.js';
import { ChatStarter } from '../chat-starter.js';
import { registerChatQueryRoutes } from '../chat-query-routes.js';
import { registerChatRoutes } from '../chat-routes/index.js';
import { registerChatSearchRoutes } from '../chat-search-routes.js';
import { sendExpoData } from '../notifications/expo.js';
import type { ChatSubscriptions } from '../pending-work.js';
import { startReadMarkPush } from '../read-marks-push.js';
import { registerReadMarkRoutes } from '../read-marks-routes.js';
import { DEFAULT_SETTINGS } from '../settings.js';
import type { ServerQueue } from '../server-queue.js';
import type { SharedSettingsService } from '../shared-settings/index.js';
import type { WsHub } from '../ws-hub.js';
import type { ArtifactsArea } from './artifacts.js';
import type { CoreArea } from './core.js';
import type { DraftsArea } from './drafts.js';
import type { PermissionsArea } from './permissions.js';

/** What a surface does with chats over REST: spawn and manage them, search, read a blob, continue, and open the links in them. */
export function buildChatsArea(
  app: FastifyInstance,
  opts: BuildOptions,
  core: CoreArea,
  deps: {
    hub: WsHub;
    serverQueue: ServerQueue;
    settings: SharedSettingsService;
    drafts: DraftsArea;
    artifacts: ArtifactsArea;
    rehome: (move: ChatMove) => Promise<void>;
    permissions: PermissionsArea;
    subscriptions: ChatSubscriptions;
  },
): { chatStarter: ChatStarter } {
  const { log, registry, idGenerator, chatState, hostLink } = core;
  const { hub, serverQueue, settings, drafts, artifacts } = deps;
  const heldSpawns = new HeldSpawnStore({
    dataDir: core.accountDir,
    logger: log.child({ component: 'held-spawns' }),
  });
  const dropHeld = (chatId: string): void => {
    serverQueue.clear(chatId);
    heldSpawns.forget(chatId);
  };
  const broadcastChatState = (event: ChatStateEvent): void => hub.broadcastChatState(event);
  const chatStarter = new ChatStarter({
    logger: log.child({ component: 'chat-starter' }),
    hostLink,
    modelCatalogues: core.modelCatalogues,
    roster: core.store.roster,
    chatState,
    dropHeld,
    heldMessages: (chatId) => serverQueue.held(chatId),
    heldRefusal: {
      spawns: heldSpawns,
      newChatDrafts: drafts.newChatDrafts,
      newChatAttachments: drafts.newChatAttachments,
      attachmentsDir: drafts.attachmentsDir,
      newChatDraftAttachmentsDir: drafts.newChatDraftAttachmentsDir,
    },
    accountReport: (hostId, backendId) => hub.accountReport(hostId, backendId),
    broadcastChatState,
    // Read per request so a change in Settings reaches the next spawn.
    defaultModel: () => settings.current().defaultModel ?? DEFAULT_SETTINGS.defaultModel,
    ...(opts.spawnErrorWaitMs !== undefined ? { spawnErrorWaitMs: opts.spawnErrorWaitMs } : {}),
  });
  registerChatRoutes(app, {
    chatStarter,
    artifactsDir: artifacts.artifactsDir,
    live: artifacts.live,
    continueChat: (chatId, surfaceId) => hub.forwardContinue(chatId, surfaceId),
    logger: log.child({ component: 'chat-routes' }),
    registry,
    hostLink,
    hostAsks: core.hostAsks,
    modelCatalogues: core.modelCatalogues,
    roster: core.store.roster,
    chatState: core.chatState,
    records: core.store.records,
    subscriptions: deps.subscriptions,
    composerDrafts: drafts.composerDrafts,
    composerAttachments: drafts.composerAttachments,
    attachmentsDir: drafts.attachmentsDir,
    dropHeld,
    outcomeOf: (message, send) => serverQueue.outcomeOf(message, send),
    rehome: deps.rehome,
    refuseAway: core.refuseAway,
    idGenerator,
    broadcastChatState,
    ...(opts.hostAnswerWaitMs !== undefined ? { hostAnswerWaitMs: opts.hostAnswerWaitMs } : {}),
  });
  registerChatQueryRoutes(app, {
    registry,
    hostLink,
    chatState,
    roster: core.store.roster,
    store: core.store,
    composerDrafts: drafts.composerDrafts,
    composerAttachments: drafts.composerAttachments,
    attachmentsDir: drafts.attachmentsDir,
    dropHeld,
    permissions: deps.permissions.permissions,
  });
  chatState.onSectionsMoved(
    (moved) => void hub.sendToAll({ type: 'chats.moved', count: moved.length }),
  );
  registerReadMarkRoutes(app, {
    registry,
    store: core.store,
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
  registerChatSearchRoutes(app, { registry, store: core.store });
  // Where a tool-output body comes from once a reader opens that row of a replay.
  const media = createMediaLinks(loadLinkSecret(core.secrets));
  registerBlobRoutes(app, {
    roster: core.store.roster,
    hostAsks: core.hostAsks,
    records: core.store.records,
    media,
  });
  // What a chat's agent was handed, and the text of the files in it, relayed from the host.
  registerContextRoutes(app, {
    registry,
    roster: core.store.roster,
    records: core.store.records,
    hostAsks: core.hostAsks,
  });
  // Provider switch, move, and a session that is gone.
  registerChatContinueRoutes(app, {
    logger: log.child({ component: 'chat-continue-routes' }),
    registry,
    hostLink,
    roster: core.store.roster,
    records: core.store.records,
    newChatDrafts: drafts.newChatDrafts,
    idGenerator,
  });
  return { chatStarter };
}
