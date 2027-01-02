// Fastify app factory — exported separately from the listener so tests can
// `await build()` and call `app.inject()` without binding a port.

import type { SurfaceConnections } from './areas/connections.js';
import type { FastifyInstance } from 'fastify';
import { createServer } from './http/create-server.js';
import { buildAccountsArea } from './areas/accounts.js';
import { buildActivityArea } from './areas/activity.js';
import { openToAgents } from './areas/agent-requests.js';
import { buildArtifactsArea } from './areas/artifacts.js';
import { buildAuthArea } from './areas/auth.js';
import { buildAppItemsArea, openAppItems } from './areas/app-items.js';
import { buildChatsArea } from './areas/chats.js';
import { buildCoreArea } from './areas/core.js';
import { buildDevicesArea } from './areas/devices.js';
import { buildDownloadsArea } from './areas/downloads.js';
import { buildDraftsArea } from './areas/drafts.js';
import { buildHostsArea } from './areas/hosts.js';
import { buildMemoriesArea } from './areas/memories.js';
import { buildHubArea } from './areas/hub.js';
import { buildJobsArea, openJobStore } from './areas/jobs.js';
import { buildManagerArea } from './areas/manager.js';
import { buildMoveArea } from './areas/move.js';
import { buildRehome } from './areas/rehome.js';
import { buildNotificationsArea } from './areas/notifications.js';
import { buildCheckArea } from './areas/check.js';
import { registerCheckRoutes } from './check/routes.js';
import { buildPermissionsArea } from './areas/permissions.js';
import { buildSettingsArea } from './areas/settings.js';
import { buildSupportArea } from './areas/support.js';
import { buildServerInfoArea } from './areas/server-info.js';
import { buildUpdatesArea } from './areas/updates.js';
import { buildVoiceArea } from './areas/voice.js';
import { buildWebArea } from './areas/web.js';
import type { UpdateControl } from './update-control.js';
import type { HostAwayTimers } from './host-away.js';
import type { Registry } from './registry.js';
import type { AdministratorsFolder } from './administrator.js';
import type { SealedStore } from './sealed-store.js';
import type { PresenceTracker } from './presence.js';
import type { HostLink } from './host-link.js';
import type { WsHub } from './ws-hub.js';
import type { ChatState } from './chat-state.js';
import type { ServerQueue } from './server-queue.js';
import type { ComposerDraftStore } from './composer-drafts.js';
import type { ReadMarkStore } from './read-marks.js';
import type { ViewPositionStore } from './view-position.js';
import type { ListViewStore } from './list-view.js';
import type { NewChatDraftStore } from './new-chat-drafts.js';
import type { TaskStore } from './tasks.js';
import type { ReportStore } from './reports.js';
import type { DraftAttachmentStore } from './draft-attachments.js';
import type { FolderRegistry } from './folder-registry.js';
import type { JobsInterface } from './jobs/types.js';
import type { AddressBook } from './jobs/webhook/addresses.js';
import type { ZoneMovable } from './jobs/zone-move.js';
import type { JobDispatcher } from './jobs/dispatcher.js';
import type { HooksInterface } from './hooks/types.js';
import type { HookRunner } from './hooks/runner.js';
import type { CronScheduler } from './jobs/cron.js';
import type { RecurrenceScheduler } from './jobs/recurrence.js';
import type { NeedsYouNotifier } from './notifications/needs-you.js';
import type { NotificationRouter, PushBackend } from './notifications/router.js';
import type { NotificationLog } from './notifications/log.js';
import type { CallOrchestrator } from './notifications/call-orchestrator.js';
import type { BatchStore } from './batch/store.js';
import type { BatchNotifier } from './notifications/batch.js';
import type { ManagerFinishedCollector } from './manager-finished.js';
import type { Store } from './store.js';
import type { HostInbox } from './host-inbox.js';
import type { IssueFiler } from './issue-filer.js';
import type { GeoResult } from './ip-geo.js';
import type { RelayService } from './relay-service.js';
import type { MoveService } from './server-move/service.js';

export interface BuildOptions {
  logger?: boolean | object;
  /** Names at the top of the data folder the server itself holds open, such as its listening socket. */
  keepInDataDir?: string[];
  /** Which proxy header names the caller (edge/trusted-proxy.ts). Absent: none is believed. */
  edge?: import('./edge/index.js').TrustedProxySetting;
  /** Where an address is, for sign-in requests (`ip-geo.ts` when unset). Tests inject. */
  locateIp?: (ip: string) => Promise<GeoResult>;
  webDistDir?: string;
  /** Required for WS auth + pairing — file-backed registry is loaded from this dir. */
  dataDir?: string;
  /** The one auto-update switch (update-control.ts); a held-open default in tests. */
  updateControl?: UpdateControl;
  /** Timings of a host going away and returning (tests shorten them). */
  hostAway?: Partial<HostAwayTimers>;
  terminalLossWindowMs?: number;
  /** Inject a registry directly (tests); otherwise loaded from dataDir. */
  registry?: Registry;
  /** The data folder's sealed store, when the caller already opened it; otherwise opened here. */
  secrets?: SealedStore;
  /** Inject the host link (tests). Production uses InboundHostLink. */
  hostLink?: HostLink;
  /**
   * The version this server is about to restart into, read when it shuts down
   * and sent to every host and surface in the going-away notice. Null when it
   * is not known (a plain restart).
   */
  restartTarget?: () => string | null;
  /** Guards the dev-only diagnostic routes; unset or under 16 characters leaves them off. */
  internalToken?: string;
  /** The server's reachability through a relay, when it has one (`relay-service.ts`). */
  relay?: RelayService;
  /** The server's part in a move to another machine (`server-move/`); absent in tests that have none. */
  moves?: MoveService;
  /** Where the machine's administrator vouches for a recovery; tests, not run by root, give a folder of their own. */
  administrator?: AdministratorsFolder;
  /** Holds pairing-code slots for a public address with no relay (tests supply their own; otherwise the relay's slot directory is used). */
  directSlots?: { claim(slot: string, expiresAt: number): Promise<void> };
  /** Override clock for tests. */
  nowMs?: () => number;
  helloTimeoutMs?: number;
  /** How often a surface's socket is pinged, and how long it may stay silent (tests shorten it). */
  surfaceKeepalive?: { pingIntervalMs: number; silenceTimeoutMs: number };
  /** Test hook: deterministic ULID generator. */
  idGenerator?: () => string;
  /** Override the POST /api/chats spawn-error wait window (default 5000ms). */
  spawnErrorWaitMs?: number;
  /** Override the wait for a host to say what came of a chat's model change (tests). */
  hostAnswerWaitMs?: number;
  /** Override POST /api/jobs/recurrence/translate's daemon-wait window (tests). */
  recurrenceTranslateTimeoutMs?: number;
  /** Wait for the host's voice-note transcript (tests). */
  voiceNoteTimeoutMs?: number;
  /** How long a direct call's cloud speech waits for the chat's host. Tests shorten it. */
  directSpeechTimeoutMs?: number;
  /** Days a request to a webhook stays in its log (`webhooks.requestRetentionDays`); default 30. */
  webhookRequestRetentionDays?: number;
  /** Inject a jobs store (tests); otherwise constructed from dataDir. */
  jobsStore?: JobsInterface & AddressBook & ZoneMovable;
  /** Inject a composer-draft store (tests); otherwise constructed from dataDir. */
  composerDrafts?: ComposerDraftStore;
  viewPosition?: ViewPositionStore;
  listView?: ListViewStore;
  /** Inject a new-chat-draft store (tests); otherwise constructed from dataDir. */
  newChatDrafts?: NewChatDraftStore;
  tasks?: TaskStore;
  agentReports?: ReportStore;
  /** Inject draft-attachment stores (tests); otherwise constructed from dataDir. */
  composerAttachments?: DraftAttachmentStore;
  newChatAttachments?: DraftAttachmentStore;
  /** Disable the chokidar watcher in tests. */
  jobsWatch?: boolean;
  /** Inject a hooks store (tests); otherwise constructed from dataDir. */
  hooksStore?: HooksInterface;
  /** Disable the hooks store's chokidar watcher in tests. */
  hooksWatch?: boolean;
  /** Inject a push backend (tests); production uses Expo's push API. */
  pushBackend?: PushBackend;
  /** Data-only push sender (tests); production posts to Expo. */
  sendPushData?: (tokens: string[], data: Record<string, string>) => Promise<{ failed: string[] }>;
  /** Inject a pairing-nonce store (tests); otherwise an in-memory store. */
  pairingNonceStore?: import('@patch/auth').PairingNonceStore;
  /** Inject the Claude token check (tests). */
  validateClaudeToken?: (token: string) => Promise<import('@patch/auth').ClaudeTokenValidation>;
  /** Swaps a claude.ai sign-in code for a token; tests stand in for Anthropic. */
  exchangeClaudeCode?: typeof import('@patch/auth').exchangeClaudeSignInCode;
  listenForClaudeSignIn?: typeof import('@patch/auth').listenForClaudeSignIn;
  chatgptDevice?: import('./settings-routes.js').SettingsRoutesDeps['chatgptDevice'];
  mcpOAuth?: import('./settings-routes.js').SettingsRoutesDeps['mcpOAuth'];
  /** Inject the OpenAI key check (tests). */
  validateOpenAIKey?: import('./shared-settings/index.js').ValidateOpenAIKey;
  /** Inject the HTTP client for provider-key checks (tests). */
  keyCheckFetch?: import('./provider-key-check.js').FetchLike;
  /** Inject what sends A2A push notifications, which go to public addresses alone (tests). */
  a2aPushFetch?: import('./a2a/push.js').PushNoticesDeps['fetch'];
}

export interface BuiltApp {
  app: FastifyInstance;
  registry: Registry;
  presence: PresenceTracker;
  hostLink: HostLink;
  wsHub: WsHub;
  connections: SurfaceConnections;
  chatState: ChatState;
  readMarks: ReadMarkStore;
  serverQueue: ServerQueue;
  composerDrafts: ComposerDraftStore;
  viewPosition: ViewPositionStore;
  listView: ListViewStore;
  newChatDrafts: NewChatDraftStore;
  tasks: TaskStore;
  composerAttachments: DraftAttachmentStore;
  newChatAttachments: DraftAttachmentStore;
  folderRegistry: FolderRegistry;
  jobs: JobsInterface;
  jobDispatcher: JobDispatcher;
  hooks: HooksInterface;
  hookRunner: HookRunner;
  cronScheduler: CronScheduler;
  recurrenceScheduler: RecurrenceScheduler;
  notificationRouter: NotificationRouter;
  needsYou: NeedsYouNotifier;
  notificationLog: NotificationLog;
  callOrchestrator: CallOrchestrator;
  batchStore: BatchStore;
  batchNotifier: BatchNotifier;
  managerFinished: ManagerFinishedCollector;
  /** The server's log of each chat's transcript. */
  store: Store;
  /** What is owed to each host: messages not yet acknowledged. */
  hostInbox: HostInbox;
  issueFiler: IssueFiler;
  /** Ask every connected voice device to check for new firmware now; resolves with how many took it. */
  checkVoiceFirmware: () => Promise<number>;
  /** Calls open right now: a host's records, and audio relayed for a host that predates them. */
  calls: { active(): number };
}

export async function build(opts: BuildOptions = {}): Promise<FastifyInstance> {
  const built = await buildAll(opts);
  return built.app;
}

/**
 * Builds the server one area at a time, each only from areas above it, so
 * every dependency exists when it is wanted. Teardown is the reverse of this
 * order: each area registers its own `onClose` as it is built.
 */
export async function buildAll(opts: BuildOptions = {}): Promise<BuiltApp> {
  const { app, logging } = await createServer(opts);

  const core = await buildCoreArea(app, opts);
  const settings = buildSettingsArea(app, opts, core);
  const check = buildCheckArea(app, core, settings);
  const permissions = buildPermissionsArea(app, core, settings, check.gate);
  registerCheckRoutes(app, {
    ...check,
    registry: core.registry,
    answerSubject: permissions.answerSubject,
    now: core.now,
    ...(opts.administrator ? { administrator: opts.administrator } : {}),
  });
  const web = await buildWebArea(app, opts);
  const drafts = buildDraftsArea(app, opts, core, settings);
  const activity = buildActivityArea(app, core, permissions);
  const memories = buildMemoriesArea(app, core);
  const devices = buildDevicesArea(app, opts, core, settings);
  const jobs = openJobStore(app, opts, core);
  const appItems = openAppItems(core);
  const notifications = buildNotificationsArea(app, core, settings, devices, jobs, appItems);
  const downloads = buildDownloadsArea(app, opts, core, settings, notifications);
  const artifacts = buildArtifactsArea(app, core, settings);
  const { hub, serverQueue, lostChats } = buildHubArea(app, opts, core, {
    settings,
    drafts,
    devices,
    activity,
    notifications,
    downloads,
    web,
    permissions,
    appItems,
    subscriptions: jobs.subscriptions,
  });
  const manager = buildManagerArea(app, core, { settings, notifications, hub, appItems });
  const rehome = buildRehome(core, { hub });
  const hosts = buildHostsArea(app, opts, core, {
    hub,
    serverQueue,
    downloadsDir: downloads.dir,
    permissions: permissions.permissions,
  });
  buildMoveArea(app, opts, core, { hub });
  buildUpdatesArea(app, core, { hub, downloads, web });
  buildServerInfoArea(app, core);
  const voice = buildVoiceArea(app, opts, core, { devices, hub });
  const { chatStarter } = buildChatsArea(app, opts, core, {
    hub,
    serverQueue,
    settings,
    drafts,
    artifacts,
    rehome,
    permissions,
    subscriptions: jobs.subscriptions,
  });
  const { tieAppItem } = buildAppItemsArea(app, core, {
    store: appItems,
    chatStarter,
    folders: hosts.folderRegistry,
    subscriptions: jobs.subscriptions,
    pushFetch: opts.a2aPushFetch,
  });
  buildAccountsArea(app, opts, core, { settings, permissions });
  const issueFiler = buildSupportArea(app, core, logging, {
    deviceLogs: notifications.deviceLogs,
    hostFiles: hosts.hostFiles,
    hub,
  });
  const scheduling = buildJobsArea(app, opts, core, {
    lostChats,
    jobs,
    settings,
    permissions,
    tieAppItem,
  });
  const { signInLabel } = buildAuthArea(app, opts, core, {
    removeHost: hosts.removeHost,
    settings,
    devices,
    voice,
    notifications,
    jobs,
    hooks: scheduling.hooks,
    levels: permissions.levels,
    downloadsDir: downloads.dir,
    rehome,
  });
  openToAgents(core, permissions, {
    checkRequired: () => check.gate.required(),
    settings,
    jobs,
    hooks: scheduling.hooks,
    memories,
    templates: artifacts.library,
    requestLog: scheduling.requestLog,
    newChatDrafts: drafts.newChatDrafts,
    hostFiles: hosts.hostFiles,
    signInLabel,
  });

  return {
    app,
    registry: core.registry,
    presence: core.presence,
    hostLink: core.hostLink,
    wsHub: hub,
    connections: core.connections,
    chatState: core.chatState,
    readMarks: core.readMarks,
    serverQueue,
    composerDrafts: drafts.composerDrafts,
    viewPosition: drafts.viewPosition,
    listView: drafts.listView,
    newChatDrafts: drafts.newChatDrafts,
    tasks: drafts.tasks,
    composerAttachments: drafts.composerAttachments,
    newChatAttachments: drafts.newChatAttachments,
    folderRegistry: hosts.folderRegistry,
    jobs,
    jobDispatcher: scheduling.jobDispatcher,
    hooks: scheduling.hooks,
    hookRunner: scheduling.hookRunner,
    cronScheduler: scheduling.cronScheduler,
    recurrenceScheduler: scheduling.recurrenceScheduler,
    notificationRouter: notifications.router,
    needsYou: notifications.needsYou,
    notificationLog: core.notificationLog,
    callOrchestrator: notifications.callOrchestrator,
    batchStore: notifications.batchStore,
    batchNotifier: notifications.batchNotifier,
    managerFinished: manager.managerFinished,
    store: core.store,
    hostInbox: core.hostInbox,
    issueFiler,
    checkVoiceFirmware: () => devices.control.checkFirmware(),
    calls: { active: () => hub.callsUp() + voice.audioCalls.active() },
  };
}
