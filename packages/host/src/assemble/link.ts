import { AccountsClient, ServerApiClient } from '../accountsClient.js';
import { ACP_BACKEND_ID } from '../acpRegistry.js';
import { ArtifactAutoRepublisher, ArtifactPublisher } from '../artifacts.js';
import { UnconfiguredWhisperBackend } from '../audio/whisper.js';
import { RemoteJobsStore } from '../jobs-interface.js';
import { chatSettingsFrames } from '../link/chatSettingsFrames.js';
import { daemonFrames } from '../link/daemonFrames.js';
import { createHostAdmin } from '../link/hostAdmin.js';
import { createRequestFrames } from '../link/requestFrames.js';
import { detach, rows } from '../link/router.js';
import {
  handleCrossHostSendTo,
  handleCrossHostSpawn,
  handleCrossHostStop,
} from '../link/spawnRequest.js';
import { createVoiceFrames } from '../link/voiceFrames.js';
import { PadClient } from '../pads.js';
import { ServerEventsClient } from '../serverEventsClient.js';
import type { AudioRelayBridge } from '../audio-relay-bridge.js';
import type { AudioServerHandle } from '../audio/server.js';
import type { createRecordImports } from '../recordImport.js';
import type { createRemoteHost } from '../link/remoteHost.js';
import type { createServerAsk } from '../serverAsk.js';
import type { createSessions } from '../link/sessions.js';
import type { createSpecialThreadsHost } from '../specialThreadsHost.js';
import type { createSnapshotHost } from '../snapshotHost.js';
import type { MeetingManager } from '../meeting.js';
import type { QueuePullClient } from '../queuePull.js';
import type { LinkGreeting } from '../link/greeting.js';
import type { FrameRouter } from '../link/router.js';
import type { Logger } from 'pino';
import type { assembleAccounts } from './accounts.js';
import type { ClaudeAccounts, HostSettings, Port } from './types.js';

type Opt<
  F extends (...a: never[]) => unknown,
  K extends keyof Parameters<F>[0],
> = Parameters<F>[0][K];
type Admin = typeof createHostAdmin;
type Requests = typeof createRequestFrames;

export interface LinkDeps {
  patchHome: string;
  hostId: string;
  logger: Logger;
  port: Port;
  router: FrameRouter;
  greeting: LinkGreeting;
  settings: HostSettings;
  claudeAccounts: ClaudeAccounts;
  accounts: ReturnType<typeof assembleAccounts>;
  providerKeys: Opt<typeof createVoiceFrames, 'providerKeys'>;
  voice: Opt<typeof createVoiceFrames, 'voice'>;
  chatVoice: Opt<typeof createVoiceFrames, 'chatVoice'>;
  daemon: Opt<Requests, 'daemon'>;
  folderRegistry: Opt<Requests, 'folderRegistry'>;
  describeHost: Opt<Requests, 'describeHost'>;
  strayProcesses: Opt<Requests, 'strayProcesses'>;
  aiJobs: Opt<Requests, 'aiJobs'>;
  mcpApps: Opt<Requests, 'mcpApps'>;
  secretsStore: Opt<Requests, 'secretsStore'>;
  usageHistory: Opt<Requests, 'usageHistory'>;
  chatTokens: Opt<Requests, 'chatTokens'>;
  specialThreads: ReturnType<typeof createSpecialThreadsHost>;
  harness: Opt<Admin, 'harness'>;
  sleepGuard: Opt<Admin, 'sleepGuard'>;
  claude: Opt<Admin, 'claude'>;
  components: Opt<Admin, 'components'>;
  hostOps: Opt<Admin, 'hostOps'>;
  selfUpdate: Opt<Admin, 'selfUpdate'>;
  hostStateStore: Opt<Admin, 'hostState'>;
  oauth: Opt<LinkGreeting['attach'], 'oauth'>;
  claudeSettingsSnapshot: Opt<LinkGreeting['attach'], 'claudeSettingsSnapshot'>;
  recordImports: ReturnType<typeof createRecordImports>;
  remote: ReturnType<typeof createRemoteHost>;
  serverAsk: ReturnType<typeof createServerAsk>;
  sessions: ReturnType<typeof createSessions>;
  snapshot: ReturnType<typeof createSnapshotHost>;
  audioRelayBridge: AudioRelayBridge;
  queuePull: QueuePullClient;
  serverApiClient: ServerApiClient;
  meetings: MeetingManager;
  audioServerNow: () => AudioServerHandle | undefined;
}

export function assembleLink(d: LinkDeps) {
  const {
    hostId: selfHostId,
    patchHome,
    logger,
    port,
    router,
    greeting,
    settings,
    claudeAccounts,
  } = d;
  const { oauth, claudeSettingsSnapshot, recordImports, remote, serverAsk, sessions, meetings } = d;
  const { audioRelayBridge, queuePull, serverApiClient, hostStateStore, secretsStore } = d;
  const { applySnapshot, answerAdopt, warmModelCatalog } = d.snapshot;
  const audioServer = d.audioServerNow;
  const { sleepGuard, claude, components, hostOps, selfUpdate, providerKeys, strayProcesses } = d;
  const { aiJobs, mcpApps, usageHistory, chatTokens } = d;
  const { daemon, folderRegistry, describeHost, specialThreads, harness, voice, chatVoice } = d;
  const { codexAccounts, acp, accountService, modelCatalog, modelEndpoints, routedBackend } =
    d.accounts;
  const { accounts: acpAccounts, registry: acpRegistry } = acp;
  // Job data lives on the server; the host's job tools relay through this store.
  const jobs = new RemoteJobsStore(port);

  // Published pages: the host owns the file, the server the public origin.
  const artifactPublisher = new ArtifactPublisher(port);
  const artifactAutoRepublisher = new ArtifactAutoRepublisher({
    folderOf: (chatId) => daemon.chatState.get(chatId)?.folder,
    publish: artifactPublisher.publish,
    emitArtifact: (chatId, a) => daemon.chatEvents.artifact(chatId, a),
    logger,
  });
  // patch_pad_* (spec/14 § Pads): the same round trip, for design spaces.
  const padClient = new PadClient(port);
  // The shared accounts, asked of the server over the same link.
  const accountsClient = new AccountsClient(port);
  const serverEventsClient = new ServerEventsClient(port);

  const spawnServices = {
    daemon,
    logger,
    buildAccountReport: (override?: { connected: boolean }) => claudeAccounts.buildReport(override),
    heldAccounts: (model: string | undefined) =>
      accountService.heldAccounts(model).map((a) => a.id),
  };
  const watchDeps = {
    hasChat: (chatId: string) => daemon.chatState.get(chatId) !== undefined,
    listWatch: (chatId: string) => daemon.watches.list(chatId),
    stopWatch: (chatId: string, taskId: string) => daemon.watches.stop(chatId, taskId),
    setWatchCheckIn: (chatId: string, taskId: string, sec: number) =>
      daemon.watch.setCheckIn(chatId, taskId, sec),
    watchOutput: (chatId: string, taskId: string, tail?: number) =>
      daemon.watch.output(chatId, taskId, tail),
  };
  greeting.attach({
    oauth,
    describeHost,
    accountReports: () => [
      claudeAccounts.buildReport(),
      codexAccounts.report(),
      acpAccounts.report(selfHostId, ACP_BACKEND_ID),
    ],
    daemon,
    announceChat: specialThreads.announceChat,
    folderRegistry,
    hostStateStore,
    claudeSettingsSnapshot,
    liveCalls: () => audioServer()?.liveCalls() ?? [],
    warmModelCatalog,
    secretsStore,
    recordImports,
    failPending: () => {
      serverEventsClient.endAll('host→server link dropped');
      remote.failReplies('the link to the Patch server dropped before the reply came');
      artifactPublisher.failAll(
        'artifact publish: host→server link dropped before the server answered',
      );
    },
  });
  const hostAdmin = createHostAdmin({
    hostId: selfHostId,
    logger,
    settings,
    hostState: hostStateStore,
    describe: describeHost,
    daemon: () => daemon,
    specialThreads,
    harness,
    sleepGuard,
    codexAccounts,
    claudeAccounts,
    claude,
    components,
    hostOps,
    selfUpdate,
  });
  const voiceFrames = createVoiceFrames({
    hostId: selfHostId,
    logger,
    settings,
    providerKeys,
    voice,
    chatVoice,
    audioServer,
  });
  const requestFrames = createRequestFrames({
    hostId: selfHostId,
    patchHome: patchHome,
    logger,
    daemon,
    strayProcesses,
    watchDeps,
    modelCatalog,
    codexAccounts,
    modelEndpoints,
    acpRegistry,
    claudeAccounts,
    accountService,
    aiJobs,
    folderRegistry,
    mcpApps,
    secretsStore,
    usageHistory,
    chatTokens,
    routedBackend,
    describeHost,
  });
  router.attach({
    open: {
      ...requestFrames.open,
      ...voiceFrames.frames.open,
      'patch.jobs.response': (event) => jobs.handleResponse(event),
      'patch.artifact.publish_response': (event) => artifactPublisher.handleResponse(event),
      'host.record_import_ack': (event) => {
        greeting.recordImportAck(event.chatId);
      },
      'host.reconciled': () => daemon.startup.resumeAfterReconciliation(),
      'patch.queue_pull.response': (event) => queuePull.handleResponse(event),
      'patch.api.response': (event) => serverApiClient.handleResponse(event),
      'patch.events.event': (event) => serverEventsClient.handleEvent(event),
      'patch.accounts.response': (event) => accountsClient.handleResponse(event),
      'patch.pad.response': (event) => padClient.handleResponse(event),
      ...sessions.frames,
      'chat.focus_change': (event) => {
        // A voice call stays on the chat it started on.
        const forSurfaceId = (event as { forSurfaceId?: string }).forSurfaceId;
        if (forSurfaceId !== undefined) {
          daemon.permissions.noteFocus(forSurfaceId, event.chatId);
        }
      },
      'patch.diag.inject_permission': (event) =>
        daemon.permissions.inject(event.chatId, event.tool, event.description),
      'host.set_manager': (event, sender) => {
        // The named host runs the Manager, the rest do not.
        const nowHome = event.hostId === selfHostId;
        if (nowHome !== settings.runsManager) {
          settings.set({ runsManager: nowHome });
          logger.info({ runsManager: settings.runsManager }, 'manager-host flag changed');
          if (nowHome) {
            specialThreads.create();
            specialThreads.announce();
          }
        }
        sender(describeHost());
      },
      ...rows(
        [
          'patch.list_chats.response',
          'patch.search_chats.response',
          'patch.activity.response',
          'timers.response',
          'screens.response',
        ],
        (event) => serverAsk.accept(event),
      ),
      ...remote.frames,
      ...rows(['host.online', 'host.offline'], (event) => {
        // A cross-chat call to a down host must fail inside the turn, so down hosts are tracked.
        if (event.type === 'host.online') greeting.onlineHosts.add(event.hostId);
        else greeting.onlineHosts.delete(event.hostId);
      }),
      'patch.audio_relay.open': (event) => audioRelayBridge.handleOpen(event),
      ...rows(['patch.audio_relay.frame', 'patch.audio_relay.close'], (event) => {
        if (event.type === 'patch.audio_relay.frame') audioRelayBridge.handleFrame(event);
        else audioRelayBridge.handleClose(event);
      }),
      ...detach(
        daemonFrames({
          ...spawnServices,
          meetings,
          speechSetUp: () =>
            settings.voiceConfig.meeting !== 'local' ||
            (voice.speech() !== undefined &&
              !(voice.speech()?.stt.current() instanceof UnconfiguredWhisperBackend)),
        }),
      ),
      ...chatSettingsFrames({
        daemon,
        logger,
        describeHost,
        heldAccounts: spawnServices.heldAccounts,
      }),
      'patch.send_to': (event, sender) => handleCrossHostSendTo(event, spawnServices, sender),
      'patch.stop': (event, sender) => handleCrossHostStop(event, spawnServices, sender),
    },
    hostScoped: {
      ...requestFrames.hostScoped,
      ...voiceFrames.frames.hostScoped,
      'settings.snapshot': async (event, sender) => {
        const error = await applySnapshot(event);
        sender({
          type: 'settings.applied',
          hostId: selfHostId,
          version: event.version,
          ...(error ? { error } : {}),
        });
      },
      'settings.adopt.request': async (event, sender) => {
        sender(await answerAdopt(event));
      },
      ...acp.logins.frames,
      ...hostAdmin,
      'patch.spawn': (event, sender) => handleCrossHostSpawn(event, spawnServices, sender),
    },
  });
  // Dial the server as early as the wiring allows; emits before `auth.ok` buffer in the link.
  return {
    voiceFrames,
    jobs,
    artifactPublisher,
    artifactAutoRepublisher,
    padClient,
    accountsClient,
    serverEventsClient,
  };
}
