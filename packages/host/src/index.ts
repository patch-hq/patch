import { randomUUID } from 'node:crypto';
import { socketWsUrl } from './localSocket.js';
import { ServerApiClient } from './accountsClient.js';
import { createDarkWake } from './darkWake.js';
import { FolderTrust } from './folderTrust.js';
import { relayBridgeEnv, startRelayBridgeFromEnv } from './relayBridge.js';
import { addBridgeKeyToFetch, bridgeHeaders } from '@patch/wire/bridge-key';
import { acquireHomeLock, type HomeLock } from './homeLock.js';
import { createLifecycle } from './hostLifecycle.js';
import type { StepReport } from './shutdownSteps.js';
import { mkdirSync, realpathSync } from 'node:fs';
import { privateDir } from '@patch/wire/private-dir';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { startBootInfra, pairHost } from './bootInfra.js';
import { previousRunStoppedInOrder } from './runDiag.js';
import type { MainTestHooks } from './testing.js';
import { loadConfig, patchHomeFrom } from './config.js';
import { assembleControl } from './assemble/control.js';
import { createServerAsk } from './serverAsk.js';
import { createServerAsks } from './server-asks.js';
import type { LinkPort } from './linkPort.js';
import { lineUp, type SandboxState } from '@patch/wire';
import { createMetaStore } from './meta.js';
import type { MeetingManager } from './meeting.js';
import { createMeetings } from './meetingSetup.js';
import { BUILD_TARGET, BUILT_AT, GIT_SHA, VERSION } from './version.js';
import { HostEnv } from './hostEnv.js';
import { checkSandbox } from './sandboxState.js';
import { UpdateService } from './update/service.js';
import { SELF_CHECK_FLAG } from './processFlags.js';

import { ClaudeProvision } from './claudeProvision.js';
import { createServerLink } from './serverLink.js';
import { createRecordImports } from './recordImport.js';
import { createHostOps } from './link/hostOps.js';
import { chatErrorFrame } from './link/chatCommands.js';
import { LinkGreeting } from './link/greeting.js';
import { FrameRouter } from './link/router.js';
import { Outbox } from './outbox.js';
import { InboxCursor } from './inboxCursor.js';
import { FolderRegistry } from './folders.js';
import { assembleAccounts } from './assemble/accounts.js';
import { assembleAvailability } from './assemble/availability.js';
import { HostStateStore } from './hostState.js';
import { createHarness } from './harness.js';
import { SPECIAL_THREAD_IDS, specialThreadFolder } from './specialThreads.js';
import { createSpecialThreadsHost } from './specialThreadsHost.js';
import { assembleLink } from './assemble/link.js';
import { ServerEndpoint } from './server-move/endpoint.js';
import { createServerMove } from './server-move/index.js';
import { createSnapshotHost } from './snapshotHost.js';
import { createRemoteHost } from './link/remoteHost.js';
import { createAiJobs } from './aiJobs.js';
import { startHostHealth } from './hostHealth.js';
import { createDaemon } from './daemonHost.js';
import { bootClaude } from './bootClaude.js';
import { createSessions } from './link/sessions.js';
import { startAsNobody } from './launchEnv.js';
import { installShutdown } from './hostShutdown.js';
import { createVoiceHost } from './speech/voiceHost.js';
import { createHostDescription } from './hostDescription.js';
import { createMemorySync, withMemorySync } from './memorySync.js';
import { ClaudeAccountEnv, withAccountEnv } from './claudeAccountEnv.js';
import { createHostSettings } from './hostSettings.js';
import { hostPromptSource, prompts } from './promptStore.js';
import { AudioRelayBridge } from './audio-relay-bridge.js';
import { mcpAppServers, mcpServerIdentity } from './mcpServers.js';
import { McpApps, mcpAppConnector } from './mcpApps.js';
import { ProviderKeyStore } from './providerKeys.js';
import { CredentialBroker } from './credentialBroker.js';
import { claudeHomeFromProjectsRoot } from './claudeSettings.js';
import { fileURLToPath } from 'node:url';
import type { AudioServerHandle } from './audio/server.js';
import { startAudioHost } from './audioHost.js';
import { CallRegistry } from './calls/callRegistry.js';
import { CallStore } from './calls/callStore.js';
import { ringOutcomeTurn } from './calls/ringOutcome.js';
import { createVoiceReplyBridge } from './audio/replyBridge.js';
import { createChatVoiceWiring } from './chatVoiceWiring.js';
import type { FastifyInstance } from 'fastify';
import { ApprovalGate } from './permission/gate.js';
import { LateRuns, lineText, PERMISSION_ID } from './permission/late.js';
import { permissionLineOf } from '@patch/wire/access';
import { Replays } from './control/caller.js';
import { OwedCancels } from './permission/owedCancels.js';
import { tellStopAsker } from './runDiag.js';
import { ChatLookupError } from './audio/chatLookup.js';

export async function main(testHooks?: MainTestHooks): Promise<void> {
  startAsNobody();
  // A host whose server is reachable only through a relay dials a loopback
  // listener that carries it there; it has to be up before anything dials.
  await startRelayBridgeFromEnv(process.env);
  // The server address may also be another process's bridge (a host the desktop app installed).
  addBridgeKeyToFetch(patchHomeFrom(process.env));
  const config = loadConfig({
    speechBackend: new HostStateStore(patchHomeFrom(process.env)).get().speechBackend,
  });
  // One host per state directory, checked before anything is read or written,
  // and let go again if startup fails.
  privateDir(config.patchHome);
  const homeLock = acquireHomeLock(config.patchHome);
  process.once('exit', () => homeLock.release());
  try {
    await startHost(config, homeLock, testHooks);
  } catch (err) {
    homeLock.release();
    throw err;
  }
}

async function startHost(
  config: ReturnType<typeof loadConfig>,
  homeLock: HomeLock,
  testHooks?: MainTestHooks,
): Promise<void> {
  // Bound before anything touches shared state (bootInfra.ts).
  const boot = await startBootInfra(config, { logStream: testHooks?.logStream });
  const { logger, noteShutdown } = boot;
  const lifecycle = createLifecycle({
    log: (r: StepReport): void => {
      if (r.overran || r.error !== undefined) {
        logger.warn({ ...r }, 'patch-daemon: shutdown step did not finish in its budget');
      } else {
        logger.debug({ ...r }, 'patch-daemon: shutdown step done');
      }
    },
  });
  // The folder `chatFolders` offers for a move here must already exist for a surface to browse it.
  for (const id of SPECIAL_THREAD_IDS) {
    mkdirSync(specialThreadFolder(config.patchHome, id), { recursive: true });
  }
  // settings.json sits one level above the transcript-history root, so PATCH_CLAUDE_PROJECTS_ROOT sandboxes it too.
  const claudeHome = claudeHomeFromProjectsRoot(config.claudeProjectsRoot);
  // Every provider key is the account's, held in memory from the latest snapshot
  // (spec/02 § Provider keys): no key file, no environment variable.
  const providerKeys = new ProviderKeyStore();

  const endpoint = await ServerEndpoint.open({
    patchHome: config.patchHome,
    ...config.configuredServer,
    env: process.env,
    relay: relayBridgeEnv(process.env),
  });
  const { selfHostId, accountPublicKey, credential, localKey, chatTokenSecret } = await pairHost(
    config,
    logger,
    () => endpoint.http(),
  );
  const serverMove = createServerMove({
    hostId: selfHostId,
    hostName: config.hostName,
    patchHome: config.patchHome,
    authHeaders: credential.headers,
    endpoint,
    logger,
    home: join(homedir(), '.patch-server'),
  });
  const port: LinkPort = {
    emit,
    send: (event) => link.send(event),
    isLinkOnline: () => greeting.online,
  };
  // Everything this host asks the server and waits for goes through this one owner.
  const serverAsks = createServerAsks({ link: port, logger });
  // Every credential this host uses is asked for over the link (spec/10 § Credentials on a host).
  const broker = new CredentialBroker({
    hostId: selfHostId,
    asks: serverAsks,
    logger,
    // The server answering ends the wait of every turn that was waiting on it (`availability` is built below).
    answered: () => availability.reachability.noteAnswer(availability.reachability.server),
  });
  providerKeys.attach((id, use) => broker.get('providerKey', id, use));
  lifecycle.own('credential asks', 'work', () => broker.close());
  const memories = createMemorySync({
    hostId: selfHostId,
    logger,
    projectsRoot: config.claudeProjectsRoot,
    manifestPath: join(config.patchHome, 'memory-manifest.json'),
    send: port.send,
  });
  const booted = bootClaude({
    config,
    logger,
    lifecycle,
    hostId: selfHostId,
    emit,
  });
  const { rawSdkBackend, claudeAccounts, accountState } = booted;
  const claudeAccountEnv = new ClaudeAccountEnv();
  const sdkBackend = withAccountEnv(
    withMemorySync(booted.sdkBackend, memories, logger),
    claudeAccountEnv,
  );
  /** What a surface can change about this host, persisted so it outlives the process. */
  const hostStateStore = new HostStateStore(config.patchHome, logger);
  const persistedHostState = hostStateStore.get();
  const metaStore = createMetaStore(config.patchHome);
  const folderTrust = new FolderTrust(config.patchHome, logger, () => [
    ...metaStore.list().map((meta) => meta.folder),
    ...(persistedHostState.folderRoots ?? []),
    ...(persistedHostState.recentFolders ?? []),
  ]);
  /** The host's shared settings: host.json, then each snapshot (hostSettings.ts). */
  const settings = createHostSettings(hostStateStore, config.hostName);
  // Every prompt Patch sends reads the user's edits from these settings, at send time.
  prompts.attach(hostPromptSource(settings));
  const accounts = assembleAccounts({
    patchHome: config.patchHome,
    hostId: selfHostId,
    logger,
    lifecycle,
    settings,
    providerKeys,
    broker,
    claudeAccounts,
    state: accountState,
    sdkBackend,
    folderTrust,
    claudeHome,
    send: port.send,
    publishHost: () => publishHost(),
    // The Manager's model is refused while there is no catalogue (no AI
    // connected yet); the first real read after a sign-in puts it on it.
    onModelsRefreshed: () => specialThreads.applyModel(),
  });
  const {
    codexAccounts,
    codexSessions,
    modelEndpoints,
    acp,
    providerAdapters,
    routedBackend,
    accountService,
    runOnAccountWithCredit,
    runOnBackgroundAccount,
    modelCatalog,
  } = accounts;

  const { accounts: acpAccounts, registry: acpRegistry } = acp;

  const voice = createVoiceHost({
    config,
    serverUrl: () => endpoint.http(),
    logger,
    lifecycle,
    settings,
    hostState: hostStateStore,
    providerKeys,
    untilAnswered: (read) => broker.untilAnswered(read),
    hostId: selfHostId,
    publish: () => publishHost(),
    ...port,
    ...(testHooks?.voiceCatalogFetch ? { catalogFetch: testHooks.voiceCatalogFetch } : {}),
  });
  const {
    components,
    speakerId,
    recentVoices,
    loadTurnDetector,
    catalog: voiceCatalog,
    ledger: voiceLedger,
    limits: providerLimits,
    notePlan: notePlanCredits,
    facts: voiceHostFacts,
    local: voiceLocal,
  } = voice;

  const harness = createHarness({
    logger,
    settings,
    hostState: hostStateStore,
    folderTrust,
    daemon: () => daemon,
    announce: () => emit(describeHost()),
    rejectionsPath: join(config.patchHome, 'mcp-rejections.json'),
    // Not urgent: it has been so for as long as the credential is wrong, and it blocks nothing now.
    onMcpRejected: (message) =>
      emit({
        type: 'notify',
        chatId: 'thread_manager',
        message,
        priority: 'normal',
        needsYou: true,
      }),
  });
  lifecycle.own('voice MCP clients', 'edges', () => harness.close());
  lifecycle.own('Claude config watcher', 'edges', harness.claudeMcp.watch());
  // MCP Apps: the servers a chat's agent sees are the ones its UI may talk to.
  const mcpApps = new McpApps({
    logger,
    serversFor: (folder) =>
      mcpAppServers(harness.claudeMcp.activeFor(folder), settings.harnessMcpServers),
    chatOf: (chatId) => daemon.chatState.get(chatId),
    connect: mcpAppConnector(logger),
  });
  const selfUpdate = new UpdateService({
    serverUrl: () => endpoint.http(),
    patchHome: config.patchHome,
    version: VERSION,
    target: BUILD_TARGET,
    autoUpdateHosts: () => settings.autoUpdateHosts,
    // A direct call's line runs on its device, so only its record says it is open.
    activeCalls: () => (audioServer?.activeCount() ?? 0) + calls.snapshot().filter(lineUp).length,
    tell: tellUpdate,
    announce: () => emit(describeHost()),
    logger,
    lifecycle,
  });
  const hostEnv = new HostEnv({
    patchHome: config.patchHome,
    secret: chatTokenSecret,
    env: process.env,
    announce: () => emit(describeHost()),
    logger,
    ...(testHooks?.readShellPath ? { readPath: testHooks.readShellPath } : {}),
  });
  let sandbox: SandboxState | undefined;

  const claude = new ClaudeProvision({
    sdkBackend: config.sdkBackend,
    home: homedir(),
    announce: () => emit(describeHost()),
    logger,
    lifecycle,
    ...(testHooks?.installClaudeCode ? { install: testHooks.installClaudeCode } : {}),
    ...(testHooks?.claudeRetryDelaysMs ? { retryDelaysMs: testHooks.claudeRetryDelaysMs } : {}),
  });
  const { describe: describeHost, publish: publishHost } = createHostDescription(settings, () => ({
    hostId: selfHostId,
    patchHome: config.patchHome,
    link,
    daemon,
    claudeAccounts,
    codexAccounts,
    claude,
    acpRegistry,
    components,
    selfUpdate,
    hostEnv,
    sandbox: () => sandbox,
    harness,
    speech: voice.speech,
    voiceLocal,
    voiceCatalog,
    voiceLedger,
    elevenLabsPlan: voice.plan,
    providerLimits,
    screenMode: () => hostStateStore.get().screenControl ?? 'ask',
    folderTrust,
  }));
  // A change to the list, from a person or from a card, is reported at once.
  folderTrust.onChange(() => publishHost());

  /** Take the account default the server just sent, and tell the surfaces. */
  const setDefaultModel = (model: string): void => {
    if (model === settings.defaultModel) return;
    settings.set({ defaultModel: model });
    logger.info({ defaultModel: model }, 'account default model changed');
    publishHost();
  };

  // A provider key an ACP agent reads changed: its next probe sees the new one.
  providerKeys.onChange(() => publishHost());

  const greeting = new LinkGreeting(selfHostId, config.patchHome, logger);
  const serverAsk = createServerAsk({
    asks: serverAsks,
    refusal: (message) => new ChatLookupError(message),
  });
  const remote = createRemoteHost({
    hostId: selfHostId,
    configuredServerUrl: config.configuredServer.http,
    logger,
    isRestricted: (chatId) => daemon.permissionMode.restrictedNow(chatId),
    asks: serverAsks,
  });
  const { webBotAuth, peekFromServer, replyFromServer, sendToViaServer } = remote;

  // This host's half of the cross-host audio relay: a session tunnelled over the link to the local audio WSS.
  const audioRelayBridge = new AudioRelayBridge({
    logger: logger.child({ component: 'audio-relay-bridge' }),
    localAudioUrl: socketWsUrl(config.audio.socketPath),
    sender: emit,
  });
  lifecycle.own('audio relay bridge', 'work', () => audioRelayBridge.dispose());
  // Assigned once the audio WSS is up; frames that need it read it lazily.
  let audioServer: AudioServerHandle | undefined;
  // Meeting mode (meeting.ts). Built once the Host exists; the link handler and
  // the preprocessInput hook below only run after full wiring.
  let meetings: MeetingManager | undefined;
  // Assigned once the host graph is built; the link closures only run after that.
  let folderRegistry: FolderRegistry;
  const sessions = createSessions({
    patchHome: config.patchHome,
    chatTokenSecret,
    logger,
    lifecycle,
    folderRegistry: () => folderRegistry,
    send: port.send,
    chatTokenFor: (chatId, restricted) => daemon.chatTokenFor(chatId, restricted),
  });

  const health = startHostHealth({
    hostId: selfHostId,
    logger,
    lifecycle,
    settings,
    releaseMemory: () => daemon.sessionTurns.releaseMemory(),
    ...port,
  });
  const { sleepGuard } = health;

  // Transcript events and Bedrock spend wait here until the server acknowledges
  // them; the spend still owed counts against the cap (`bedrockAtCap`).
  const hostOutbox = new Outbox({
    path: join(config.patchHome, 'outbox.jsonl'),
    logger,
    // A spend acknowledged is no longer owed: a cap counted with it may lift.
    onAck: () => claudeAccounts.syncCaps(),
  });
  const router = new FrameRouter(selfHostId, logger, (event, addressedTo, send) => {
    // A spawn is the one frame a surface is synchronously waiting on, so it gets the refusal as a frame.
    if (event.type === 'chat.spawn_request') {
      send(
        chatErrorFrame(
          event.chatId ?? 'pending-spawn',
          'host_not_registered',
          `chat.spawn_request addressed to ${addressedTo}, but this host is ${selfHostId}`,
        ),
      );
    }
  });
  const link = createServerLink({
    url: () => endpoint.ws(),
    dialHeaders: (url) => bridgeHeaders(url, config.patchHome),
    daemonKey: credential.current,
    hostProof: credential.proof,
    outbox: hostOutbox,
    inbox: new InboxCursor(join(config.patchHome, 'inbox.json')),
    clientVersion: VERSION,
    clientGitSha: GIT_SHA,
    clientBuiltAt: BUILT_AT,
    logger,
    // The server speaks a protocol this build cannot read: fetch the matching build.
    onGreetingUnreadable: () => {
      void selfUpdate.serverAhead().then(
        (result) =>
          logger.warn(
            { applied: result.applied, deferred: result.deferred, result: result.message },
            'self-update: requested because the server greeting was unreadable',
          ),
        (err: unknown) =>
          logger.error({ err }, 'self-update: failed after an unreadable server greeting'),
      );
    },
    onServerRestarting: (version) => selfUpdate.swapToStaged(version),
    // The server is ahead of this host: fetch the matching build now, not at the next scheduled check.
    onClientTooOld: (reason) => {
      void selfUpdate.serverAhead().then(
        (result) =>
          logger.warn(
            { applied: result.applied, deferred: result.deferred, result: result.message, reason },
            'self-update: requested because the server refused this host as too old',
          ),
        (err: unknown) => logger.error({ err }, 'self-update: failed after a too-old refusal'),
      );
    },
    onAuthed: (send, greeting_) => {
      if (greeting_.hostCredential) credential.replace(greeting_.hostCredential);
      greeting.onAuthed(send, greeting_);
      broker.connected();
      owedCancels.flush();
      remote.serverMovesCalls(greeting_.callMoves === true);
      selfUpdate.serverRunning(greeting_.serverVersion);
      selfUpdate.checkNow();
      // The network is back for the server, so likely for the providers too.
      availability.reachability.noteLinkUp();
    },
    onFrame: router.route,
    onPersonChangeApplied: (event) => {
      const { chatId } = event as { chatId: string };
      if (daemon.chatState.get(chatId)) daemon.emitState(chatId);
    },
    onDisconnected: greeting.onDisconnected,
  });
  lifecycle.own('server link', 'transport', () => link.close());

  // Reads a voice turn's streaming and final reply off this host's outbound stream.
  const voiceReplies = createVoiceReplyBridge();

  // `daemon`, `audioServer` and `linked` are read lazily: all exist by the time
  // a voice session or a chat message reaches this.
  const serverApiClient = new ServerApiClient(serverAsks);
  const voiceWiring = createChatVoiceWiring({
    settings,
    serverAsk,
    serverApi: serverApiClient,
    peekFromServer,
    replyFromServer,
    sendToViaServer,
    replies: voiceReplies,
    audioServer: () => audioServer,
    isDirectCall: (chatId) => linked!.voiceFrames.onDirectCall(chatId),
    callOpen: (callId) => calls.get(callId) !== undefined,
    callFromPreviousRun: (callId) => calls.fromPreviousRun(callId),
    directCallOn: (chatId) => calls.directCallOn(chatId),
    endDirectCall: (callId) => calls.end(callId, 'ended_by_agent'),
    switchCall: remote.switchCallViaServer,
    callRecords: {
      get: (callId) => calls.get(callId),
      take: (record, chatId, holder) => calls.take(record, chatId, holder),
      release: (callId) => {
        const released = calls.release(callId);
        if (released !== undefined && lineUp(released)) selfUpdate.callsEnded();
        return released;
      },
    },
    voiceLedger,
    providerKeys,
    notePlanCredits,
    publishHost,
    logger,
  });
  const { chatVoice, managerVoice } = voiceWiring;
  // Built once the daemon exists; the closures that read it only run after.
  let linked: ReturnType<typeof assembleLink> | undefined;
  function emit(event: import('@patch/wire').WireEvent): void {
    forward(event);
    // A freshly spawned chat may sit in a folder the published list lacks yet.
    if (event.type === 'chat.spawned') folderRegistry.refresh();
  }
  /** `emit` without the folder recompute, for re-announcing chats already listed (refresh walks every chat). */
  function forward(event: import('@patch/wire').WireEvent): void {
    // spec/14 § Artifacts — editing a published page's source republishes it.
    linked?.artifactAutoRepublisher.observe(event);
    voiceReplies.observe(event);
    chatVoice.observe(event);
    link.send(event);
  }

  // 4. Host (chat_state owner).
  // The special threads' folders live under the host user's own ~/.patch, never the working directory.
  const hostCwd = config.patchHome;

  const aiJobs = createAiJobs({
    logger,
    settings,
    sdkBackend,
    routedBackend,
    accountService,
    runOnAccountWithCredit,
    runOnBackgroundAccount,
  });
  // spec/04 § Message queueing — the server-run queue's tool-boundary pull.
  const darkWake = createDarkWake({ logger });
  // Q1 for the turn runner: whether a model can run now, from accounts, provider reachability and host state.
  const availability = assembleAvailability({
    state: accountState,
    accountService,
    adapters: providerAdapters,
    darkWake,
    isLinkOnline: port.isLinkOnline,
    serverOrigin: () => endpoint.http(),
    realProviders: config.sdkBackend === 'real',
  });
  lifecycle.own('provider reachability', 'work', () => availability.reachability.close());
  const daemon = createDaemon({
    availability,
    hostId: selfHostId,
    config,
    logger,
    chatTokenSecret,
    settings,
    harness,
    hostState: hostStateStore,
    screenModeChanged: () => publishHost(),
    metaStore,
    folderTrust,
    accountService,
    sleepGuard,
    darkWake,
    userEnv: hostEnv,
    routedBackend,
    codexSessions,
    modelCatalog,
    claudeAccounts,
    aiJobs,
    voiceReplies,
    chatVoice,
    voiceLookup: voiceWiring.lookup,
    isDirectCall: (chatId) => linked!.voiceFrames.onDirectCall(chatId),
    meetings: () => meetings,
    ...port,
  });
  daemon.mcpIdentity = (chatId, server) => {
    const chat = daemon.chatState.get(chatId);
    const spec =
      chat &&
      mcpAppServers(harness.claudeMcp.activeFor(chat.folder), settings.harnessMcpServers).find(
        (s) => s.name === server,
      );
    return spec ? mcpServerIdentity(spec) : undefined;
  };
  claudeAccounts.attach({
    hostId: selfHostId,
    outbox: hostOutbox,
    settings,
    ...port,
    onCredentialState: () => emit(describeHost()),
  });
  const owedCancels = new OwedCancels({
    file: join(config.patchHome, 'open-approvals.json'),
    serverApi: serverApiClient.request,
    logger,
  });
  const gate = new ApprovalGate({
    permissions: daemon.permissions,
    serverApi: serverApiClient.request,
    cancels: owedCancels,
    isRestricted: (chatId) => daemon.permissionMode.restrictedNow(chatId),
    turnSignal: (chatId) => daemon.turnControl.signalOf(chatId),
  });
  const replays = new Replays();
  /** Set once the control app is up: the late run is the only thing that calls it, and only after that. */
  let controlApp: FastifyInstance | undefined;
  daemon.permissions.setLate(
    new LateRuns({
      inject: async ({ chatId, restricted, approvalId }, run) => {
        const bearer = replays.mint({
          kind: 'chat',
          chatId,
          approvalId,
          ...(restricted ? { restricted: true as const } : {}),
        });
        try {
          const answer = await controlApp!.inject({
            method: run.method as 'GET',
            url: run.path,
            headers: { authorization: `Bearer ${bearer}` },
            ...(run.body !== undefined ? { payload: run.body as object } : {}),
          });
          const text = answer.body;
          return {
            status: answer.statusCode,
            body: text === '' ? null : (JSON.parse(text) as unknown),
          };
        } finally {
          replays.discard(bearer);
        }
      },
      record: recordLine,
      say: (chatId, localId, text) => tellChat(chatId, text, localId),
      render: (id, slots) => prompts.render(id, slots),
      restrictedNow: (chatId) => daemon.permissionMode.restrictedNow(chatId),
      cancel: (approvalId) => owedCancels.cancel(approvalId),
    }),
  );
  voiceWiring.attach(daemon, gate);
  const recordImports = createRecordImports({
    patchHome: config.patchHome,
    logger,
    daemon,
    announce: (state) => specialThreads.announceChat(state),
    send: port.send,
    lifecycle,
  });
  daemon.watches.configureCheckIn({
    intervalMs: settings.watchCheckInMinutes * 60_000,
  });
  meetings = createMeetings({
    patchHome: config.patchHome,
    hostCwd,
    settings,
    components,
    providerKeys,
    voiceLedger,
    sdkBackend,
    runOnAccountWithCredit,
    whisper: () => voice.speech()?.stt.current(),
    dictationTranscribers: () => voice.speech()?.stt.dictation(),
    makeVad: () => voice.ready().vad.makeVad(),
    daemon,
    emit,
    logger,
    lifecycle,
  });
  // Apply persisted auto-resume setting before hydrate so any in-flight chats
  // restored from disk get the right setting immediately.
  daemon.setAutoJobs(settings.autoJobs);
  daemon.permissions.clock.set({
    enabled: settings.questionExpiry,
    seconds: settings.questionExpirySeconds,
  });
  // Apply persisted harness config (Task 3; spec/14 § Agent behavior) before hydrate.
  harness.apply();
  await daemon.startup.hydrateInSlices({
    deferWorkUntilReconciled: true,
    previousRunStoppedInOrder: previousRunStoppedInOrder(boot.startReason),
  });
  // The host owns the folder registry: project roots first, then folders of recent chats.
  folderRegistry = new FolderRegistry({
    // Designated project roots survive a restart (`host.folder_add` is a user
    // designation, not a cache).
    registered: persistedHostState.folderRoots ?? [],
    source: {
      // The loaded chats, then the folders last published for chats not loaded.
      listChats: () => {
        const loaded = daemon.chatState.list().map((c) => ({
          chatId: c.chatId,
          folder: c.folder,
          lastUpdated: c.lastUpdated,
        }));
        const kept = hostStateStore.get().recentFolders;
        if (kept === undefined) {
          return daemon.listAll().map((c) => ({
            chatId: c.chatId,
            folder: c.folder,
            lastUpdated: c.lastUpdated,
          }));
        }
        return [
          ...loaded,
          ...kept.map((folder, i) => ({ chatId: `kept-${i}`, folder, lastUpdated: -i - 1 })),
        ];
      },
    },
    onChange: (registry) => {
      hostStateStore.update({ recentFolders: registry.recent.slice(0, 50) });
      link.send({ type: 'folders.updated', hostId: selfHostId, ...registry });
    },
  });
  const hostOps = createHostOps({
    hostId: selfHostId,
    folderRegistry,
    hostStateStore,
    claudeMcp: harness.claudeMcp,
    logger,
  });
  const specialThreads = createSpecialThreadsHost({
    hostId: selfHostId,
    patchHome: hostCwd,
    settings,
    metaStore,
    daemon: () => daemon,
    forward,
    logger,
  });

  const snapshot = createSnapshotHost({
    claudeAccountEnv,
    hostId: selfHostId,
    logger,
    patchHome: config.patchHome,
    claudeHome,
    settings,
    hostStateStore,
    providerKeys,
    broker,
    acpAccounts,
    acpRegistry,
    claudeAccounts,
    codexAccounts,
    modelCatalog,
    modelEndpoints,
    providerAdapters,
    webBotAuth,
    setDefaultModel,
    specialThreads,
    harness,
    voice,
    daemon: () => daemon,
    onAcpChange: () => acp.changed(),
    noteSnapshotApplied: () => greeting.noteSnapshotApplied(),
    send: port.send,
    publish: () => publishHost(),
  });

  /** A line about a request, recorded as a turn Patch started; the id makes a second copy of it a no-op. */
  function recordLine(
    chatId: string,
    localId: string,
    line: ReturnType<typeof permissionLineOf>,
  ): void {
    if (!daemon.startup.ensureLoaded(chatId)) {
      logger.warn({ chatId }, 'the chat is gone; not told what came of what it asked for');
      return;
    }
    daemon.intake
      .sendInput({ chatId, message: line.body, localId, origin: 'machine', started: line })
      .catch((err: Error) =>
        logger.error(
          { chatId, err: err.message },
          'could not tell the chat what came of its request',
        ),
      );
  }

  /** The update a chat asked for has ended: its chat is told in the Permission line of a request, as a late run tells it. */
  function tellUpdate(chatId: string, said: string, ran: boolean): void {
    const requestId = `update-${randomUUID()}`;
    const line = {
      requestId,
      title: 'Update Patch',
      outcome: 'allowed' as const,
      ...(ran ? { ran: 'yes' as const } : { ran: 'no' as const, reason: said }),
    };
    recordLine(
      chatId,
      `${PERMISSION_ID}${requestId}`,
      permissionLineOf(line, lineText(prompts.render.bind(prompts), line, said)),
    );
  }

  /** What came of something a chat asked for and is no longer waiting on, told to it as a machine turn like a self-wake. */
  function tellChat(chatId: string, message: string, localId: string = randomUUID()): void {
    if (!daemon.startup.ensureLoaded(chatId)) {
      logger.warn({ chatId }, 'the chat is gone; not told what came of what it asked for');
      return;
    }
    daemon.intake
      .sendInput({ chatId, message, localId, origin: 'machine' })
      .catch((err: Error) =>
        logger.error(
          { chatId, err: err.message },
          'could not tell the chat what came of what it asked for',
        ),
      );
  }

  const calls = new CallRegistry({
    store: new CallStore(join(config.patchHome, 'calls.json'), logger),
    logger: logger.child({ component: 'calls' }),
    emit,
    changed: (prev, next) => {
      chatVoice.callRecordChanged(prev, next);
      const told = ringOutcomeTurn(prev, next);
      if (told !== null) tellChat(next.chatId, told);
      if (prev !== undefined && lineUp(prev) && !lineUp(next)) selfUpdate.callsEnded();
    },
    lines: {
      close: (sessionId, reason) => audioServer?.closeLine(sessionId, reason),
      unspoken: (sessionId) => audioServer?.sessionById(sessionId)?.unspoken() ?? '',
      has: (sessionId) => audioServer?.sessionById(sessionId) !== undefined,
    },
  });
  calls.restore();
  lifecycle.own('calls', 'edges', () => calls.close());

  linked = assembleLink({
    folderTrust,
    calls,
    memories,
    patchHome: config.patchHome,
    hostId: selfHostId,
    logger,
    port,
    router,
    greeting,
    settings,
    claudeAccounts,
    accounts,
    providerKeys,
    voice,
    chatVoice,
    audioServerNow: () => audioServer,
    daemon,
    folderRegistry,
    describeHost,
    aiJobs,
    mcpApps,
    specialThreads,
    harness,
    sleepGuard,
    claude,
    components,
    hostOps,
    selfUpdate,
    hostStateStore,
    recordImports,
    remote,
    serverAsks,
    sessions,
    snapshot,
    broker,
    adoptUsage: (accountId, reading) => claudeAccounts.usage.adopt(accountId, reading),
    audioRelayBridge,
    serverApiClient,
    meetings,
    serverMoveFrames: serverMove.frames,
  });
  link.start();
  void serverMove.mover.resume();
  sessions.adopt();

  // POST /stop (control IPC) calls this; assigned once the graceful-shutdown
  // closure is defined below. Until then the endpoint 503s.
  let shutdownHook: ((askedBy?: string) => void) | undefined;
  claudeAccounts.start();

  hostEnv.start();
  void checkSandbox(process.platform).then((state) => {
    sandbox = state;
    emit(describeHost());
  });
  selfUpdate.start();
  claude.start();

  const app = await assembleControl({
    replays,
    socketPath: config.socketPath,
    patchHome: config.patchHome,
    logger,
    lifecycle,
    settings,
    localKey,
    serverRefusal: () => endpoint.refusal(),
    serverOrigin: () => endpoint.http(),
    daemon,
    gate,
    emit,
    serverLink: link,
    meetings: meetings!,
    describeHost,
    folderRegistry,
    hostOps,
    components,
    selfUpdate,
    claudeAccounts,
    accounts,
    linked,
    remote,
    serverAsk,
    serverApiClient,
    audioServer: () => audioServer,
    chatVoice,
    onShutdown: (askedBy) => shutdownHook?.(askedBy),
  });
  controlApp = app;

  // The speech stack, then the audio WSS.
  const speech = await voice.start();
  audioServer = await startAudioHost({
    onIdle: () => selfUpdate.callsEnded(),
    config,
    accountPublicKey,
    logger,
    settings,
    speech,
    daemon,
    metaStore,
    providerKeys,
    voiceCatalog,
    chatVoice,
    speakerId,
    recentVoices,
    emit,
    calls,
    lifecycle,
    ...(testHooks?.geminiWsCtor ? { geminiWsCtor: testHooks.geminiWsCtor } : {}),
    voiceFacts: voiceHostFacts,
    loadTurnDetector,
    // The Local voice agent's Claude subscription models: Claude Code on the account gate, as chats run.
    claudeSubscription: { backend: rawSdkBackend, runOnAccountWithCredit, cwd: config.patchHome },
    managerVoice,
    voiceToolbox: harness.toolbox,
    providerLimits,
  });

  if (config.sdkBackend === 'real') void codexAccounts.start();

  const { shutdown, requestStop } = installShutdown({
    hostId: selfHostId,
    logger,
    lifecycle,
    homeLock,
    daemon,
    send: port.send,
    updating: () => selfUpdate.installing(),
    stopHealth: () => health.stop(),
    noteShutdown,
    noteFinished: () => boot.noteFinished(),
    dispose: () => boot.dispose(),
  });
  shutdownHook = requestStop;
  void selfUpdate
    .ready()
    .catch((err: unknown) => logger.error({ err }, 'self-update: ready failed'));
  try {
    tellStopAsker(config.patchHome, (chatId) =>
      tellChat(
        chatId,
        '[patch] Patch on this computer was stopped as you asked, and is running again.',
      ),
    );
  } catch (err) {
    logger.error({ err }, 'could not tell the chat that asked for the stop that this host is back');
  }
  testHooks?.onReady?.({
    shutdown,
    daemon,
    folderRegistry,
    app,
    // The unwrapped backend: a test enqueues scripted runs on the mock.
    sdkBackend: rawSdkBackend,
  });
}

/* v8 ignore start -- process bootstrap: only true when this file is the OS entry point, which no
 * in-process test is (they import `main` directly). */
/**
 * Is this module the script node was asked to run? Realpath on both sides: `argv[1]` keeps the
 * path as typed (`~/.patch/current` is a symlink) while `import.meta.url` is already resolved.
 * Duplicated from `scripts/lib/is-main.mjs`, which is not part of the shipped bundle; keep in step.
 */
function isProcessEntrypoint(moduleUrl: string): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return false;
  }
}

if (isProcessEntrypoint(import.meta.url) && process.argv.includes(SELF_CHECK_FLAG)) {
  // Reaching here means every import above loaded: the bundle and the native pieces it needs.
  console.log(`patch host ${VERSION}: self-check ok`);
  process.exit(0);
} else if (isProcessEntrypoint(import.meta.url)) {
  main().catch((err: unknown) => {
    console.error('[patch-daemon] fatal:', err);
    process.exit(1);
  });
}
/* v8 ignore stop */
