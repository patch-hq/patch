import { join } from 'node:path';
import { AccountsClient, ServerApiClient } from '../accountsClient.js';
import { ACP_BACKEND_ID } from '../acpRegistry.js';
import { ArtifactDataFollower } from '../artifactData.js';
import { ArtifactAutoRepublisher, ArtifactPublisher } from '../artifacts.js';
import { UnconfiguredWhisperBackend } from '../audio/whisper.js';
import { RemoteJobsStore } from '../jobs-interface.js';
import { RemoteWebhooks } from '../webhooksRemote.js';
import { chatSettingsFrames } from '../link/chatSettingsFrames.js';
import { daemonFrames } from '../link/daemonFrames.js';
import type { HostStateStore } from '../hostState.js';
import { createHostAdmin } from '../link/hostAdmin.js';
import type { CredentialBroker } from '../credentialBroker.js';
import type { ClaudeUsageReading } from '@patch/auth';
import { createRequestFrames } from '../link/requestFrames.js';
import { OpenFiles } from '../hostFiles/openFiles.js';
import { detach, rows } from '../link/router.js';
import { handleSendTo, handleSnooze, handleSpawn, handleStop } from '../link/spawnRequest.js';
import type { CallRegistry } from '../calls/callRegistry.js';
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
import type { LinkGreeting } from '../link/greeting.js';
import type { FrameRouter, FrameTable } from '../link/router.js';
import type { Logger } from 'pino';
import type { assembleAccounts } from './accounts.js';
import type { MemorySync } from '../memorySync.js';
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
  aiJobs: Opt<Requests, 'aiJobs'>;
  mcpApps: Opt<Requests, 'mcpApps'>;
  specialThreads: ReturnType<typeof createSpecialThreadsHost>;
  harness: Opt<Admin, 'harness'>;
  sleepGuard: Opt<Admin, 'sleepGuard'>;
  claude: Opt<Admin, 'claude'>;
  components: Opt<Admin, 'components'>;
  hostOps: Opt<Admin, 'hostOps'>;
  selfUpdate: Opt<Admin, 'selfUpdate'>;
  hostStateStore: HostStateStore;
  recordImports: ReturnType<typeof createRecordImports>;
  remote: ReturnType<typeof createRemoteHost>;
  serverAsk: ReturnType<typeof createServerAsk>;
  sessions: ReturnType<typeof createSessions>;
  snapshot: ReturnType<typeof createSnapshotHost>;
  broker: CredentialBroker;
  /** A usage reading the server took for one of this host's accounts. */
  adoptUsage: (accountId: string, reading: ClaudeUsageReading) => void;
  audioRelayBridge: AudioRelayBridge;
  serverApiClient: ServerApiClient;
  meetings: MeetingManager;
  serverMoveFrames: FrameTable;
  audioServerNow: () => AudioServerHandle | undefined;
  calls: CallRegistry;
  memories: MemorySync;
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
  const { recordImports, remote, serverAsk, sessions, meetings } = d;
  const { audioRelayBridge, serverApiClient, hostStateStore } = d;
  const { applySnapshot, warmModelCatalog } = d.snapshot;
  const audioServer = d.audioServerNow;
  const { sleepGuard, claude, components, hostOps, selfUpdate, providerKeys } = d;
  const { aiJobs, mcpApps, memories } = d;
  const { daemon, folderRegistry, describeHost, specialThreads, harness, voice, chatVoice } = d;
  const { codexAccounts, acp, accountService, modelCatalog, routedBackend } = d.accounts;
  const { accounts: acpAccounts } = acp;
  // Job data lives on the server; the host's job tools relay through this store.
  const jobs = new RemoteJobsStore(port);
  // Webhooks, groups and the request log live there too.
  const webhooks = new RemoteWebhooks(port);

  // Published pages: the host owns the file, the server the public origin.
  const artifactPublisher = new ArtifactPublisher(port);
  const artifactAutoRepublisher = new ArtifactAutoRepublisher({
    rootsOf: (chatId) => daemon.chatFileRoots(chatId),
    publish: artifactPublisher.publish,
    emitArtifact: (chatId, a) => daemon.chatEvents.artifact(chatId, a),
    logger,
  });
  const artifactData = new ArtifactDataFollower({
    file: join(patchHome, 'artifact-data.json'),
    rootsOf: (chatId) => daemon.chatFileRoots(chatId),
    serverApi: serverApiClient.request,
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
    setWatchCheckIn: (chatId: string, taskId: string, sec: number) =>
      daemon.watch.setCheckIn(chatId, taskId, sec),
    watchOutput: (chatId: string, taskId: string, tail?: number) =>
      daemon.watch.output(chatId, taskId, tail),
  };
  const openFiles = new OpenFiles(selfHostId);
  greeting.attach({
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
    calls: () => d.calls.snapshot(),
    warmModelCatalog,
    recordImports,
    memories,
    openFiles,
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
    describe: describeHost,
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
    calls: d.calls,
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
    watchDeps,
    modelCatalog,
    claudeAccounts,
    accountService,
    aiJobs,
    folderRegistry,
    mcpApps,
    routedBackend,
    describeHost,
    openFiles,
  });
  router.attach({
    open: {
      ...requestFrames.open,
      'credential.response': (event) => d.broker.answer(event),
      ...voiceFrames.frames.open,
      'patch.jobs.response': (event) => jobs.handleResponse(event),
      'patch.webhooks.response': (event) => webhooks.handleResponse(event),
      'patch.artifact.publish_response': (event) => artifactPublisher.handleResponse(event),
      'host.record_import_ack': (event) => {
        greeting.recordImportAck(event.chatId);
      },
      'host.reconciled': () => {
        void daemon.startup.resumeAfterReconciliation().then(() => memories.resumed());
      },
      'chat.queue_held': (event) =>
        daemon.pending.setQueueHeld(event.chats, event.complete === true),
      'memory.changes': (event) => memories.apply(event),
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
        if (event.chatId !== null) daemon.lifecycle.reportSeen(event.chatId);
      },
      'patch.diag.inject_permission': (event) =>
        daemon.permissions.inject(event.chatId, event.tool, event.description),
      'chat.moved': (event) => specialThreads.handleMoved(event),
      ...serverAsk.frames,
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
          peekFromServer: remote.peekFromServer,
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
      'patch.send_to': (event, sender) => handleSendTo(event, spawnServices, sender),
      'patch.stop': (event, sender) => handleStop(event, spawnServices, sender),
      'patch.snooze': (event, sender) => handleSnooze(event, spawnServices, sender),
    },
    hostScoped: {
      ...requestFrames.hostScoped,
      ...d.serverMoveFrames,
      ...voiceFrames.frames.hostScoped,
      'credential.usage_reading': (event) =>
        d.adoptUsage(event.accountId, event.reading as ClaudeUsageReading),
      'settings.snapshot': async (event, sender) => {
        const error = await applySnapshot(event);
        sender({
          type: 'settings.applied',
          hostId: selfHostId,
          version: event.version,
          ...(error ? { error } : {}),
        });
      },
      ...hostAdmin,
      'patch.spawn': (event, sender) => handleSpawn(event, spawnServices, sender),
    },
  });
  // Dial the server as early as the wiring allows; emits before `auth.ok` buffer in the link.
  return {
    voiceFrames,
    jobs,
    webhooks,
    artifactPublisher,
    artifactAutoRepublisher,
    artifactData,
    padClient,
    accountsClient,
    serverEventsClient,
  };
}
