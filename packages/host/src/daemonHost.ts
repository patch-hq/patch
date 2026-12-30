import { folderAccountFor } from './folderAccount.js';
import { createScreenDriver } from './screen/index.js';
import type { Logger } from 'pino';
import { prompts } from './promptStore.js';
import type { HostConfig } from './config.js';
import type { HostSettings } from './hostSettings.js';
import type { ChatVoice } from './audio/chatVoice.js';
import type { createChatLookup } from './audio/chatLookup.js';
import type { FolderTrust } from './folderTrust.js';
import type { Harness } from './harness.js';
import { resolveChild, resolveDurableTurns, resolveMcpServer } from './bootResolve.js';
import { localSocketPath } from './localSocket.js';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { Daemon } from './chatRunner.js';
import { SharedMcpPool } from './sharedMcp.js';
import { agentHeldSession, createClaudeSessionProbe, type SessionProbe } from './history.js';
import type { ProviderId } from '@patch/wire';
import { providerForSessionId } from '@patch/wire';
import { type SdkBackend } from './sdkBackend.js';
import type { MeetingManager } from './meeting.js';
import { ClaudeAccounts } from './accounts/claudeAccounts.js';
import { chatToken } from './control/caller.js';
import { ModelCatalog } from './modelCatalog.js';
import { HostStateStore } from './hostState.js';
import { createAiJobs } from './aiJobs.js';
import { appBrowserLink } from './appBrowser.js';
import { createVoiceReplyBridge } from './audio/replyBridge.js';
import type { LinkPort } from './linkPort.js';
import { MANAGER_CHAT_ID } from './audio/chatLookup.js';

// The Daemon, built from the host's services: what it runs a chat on, how it names and judges one,
// what its agents may call, and what it tells the server.

type DaemonOptions = ConstructorParameters<typeof Daemon>[0];

export interface DaemonHostDeps extends Pick<LinkPort, 'emit' | 'send'> {
  hostId: string;
  config: HostConfig;
  logger: Logger;
  chatTokenSecret: Buffer;
  settings: HostSettings;
  harness: Pick<Harness, 'claudeMcp'>;
  hostState: Pick<HostStateStore, 'get' | 'update'>;
  metaStore: DaemonOptions['metaStore'];
  folderTrust: FolderTrust;
  accountService: DaemonOptions['accountService'];
  availability: DaemonOptions['availability'];
  sleepGuard: DaemonOptions['sleepGuard'];
  darkWake: DaemonOptions['darkWake'];
  userEnv: DaemonOptions['userEnv'];
  routedBackend: SdkBackend;
  codexSessions: SessionProbe;
  modelCatalog: ModelCatalog;
  claudeAccounts: Pick<ClaudeAccounts, 'usage'>;
  aiJobs: ReturnType<typeof createAiJobs>;
  voiceReplies: Pick<ReturnType<typeof createVoiceReplyBridge>, 'turnStarted'>;
  chatVoice: Pick<ChatVoice, 'handoffStarted' | 'turnSpokenInCall'>;
  voiceLookup: Pick<ReturnType<typeof createChatLookup>, 'openChatsRoster'>;
  isDirectCall: (chatId: string) => boolean;
  meetings: () => Pick<MeetingManager, 'contextFor'> | undefined;
  /** Screen control's mode was changed: the server is told in `host.host`. */
  screenModeChanged: () => void;
}

export function createDaemon(d: DaemonHostDeps): Daemon {
  const { hostId, config, logger, settings, hostState, metaStore, accountService } = d;
  const { routedBackend, codexSessions, modelCatalog } = d;
  const { claudeAccounts, aiJobs } = d;
  const mcpBin = resolveMcpServer(logger);
  const durableTurns = resolveDurableTurns(config, d.chatTokenSecret);
  const daemon: Daemon = new Daemon({
    ...(durableTurns ? { durableTurns } : {}),
    hostId: hostId,
    hostName: () => settings.hostName,
    defaultModel: () => settings.defaultModel,
    agentDefaultModel: () => settings.agentDefaultModel,
    spawnDefaultModel: () => settings.spawnDefaultModel,
    folderAccount: (folder, model) =>
      folderAccountFor(
        settings.folderAccounts,
        hostId,
        folder,
        accountService.heldAccounts(model).map((a) => a.id),
      ),
    // A mid-chat model change is checked against the model list this host offers.
    knownModelIds: () => modelCatalog.ids(),
    ...(hostState.get().permissionModeDefault !== undefined
      ? { permissionModeDefault: hostState.get().permissionModeDefault }
      : {}),
    metaStore,
    folderTrust: d.folderTrust,
    sdkBackend: routedBackend,
    sdkBackendKind: config.sdkBackend,
    ...(config.sdkBackend === 'real'
      ? {
          sharedMcp: new SharedMcpPool({
            socketPath: localSocketPath(config.patchHome, 'mcp'),
            proxy: resolveChild('mcp-pool-proxy'),
            secret: d.chatTokenSecret,
            stateFile: join(config.patchHome, 'shared-mcp.json'),
            // Told once per run of failures, like a refused credential (`harness.ts`).
            onFailed: (_name, message) =>
              d.emit({
                type: 'notify',
                chatId: MANAGER_CHAT_ID,
                message,
                priority: 'normal',
                needsYou: true,
              }),
          }),
        }
      : {}),
    // Whether a chat's provider session can still be resumed, asked of its provider.
    sessionStoreRoot: config.claudeProjectsRoot,
    discoverMcpServers: (folder, from) => d.harness.claudeMcp.activeFor(folder, from),
    sessionProbe: (() => {
      const probes: Record<ProviderId, SessionProbe> = {
        claude: createClaudeSessionProbe({ claudeProjectsRoot: config.claudeProjectsRoot }),
        codex: codexSessions,
        acp: agentHeldSession,
      };
      return { hasSession: (o) => probes[providerForSessionId(o.sessionId)!].hasSession(o) };
    })(),
    // OAuth gate: a no-op under SDK_BACKEND=mock; routed through the account with credit.
    accountService,
    availability: d.availability,
    generateTitle: aiJobs.generateTitle,
    goalModel: () => settings.goalModel,
    draftGoal: aiJobs.draftGoal,
    summarizeToolRun: aiJobs.summarizeToolRun,
    summarizeBranchSendBack: aiJobs.summarizeBranchSendBack,
    emit: d.emit,
    recordOnly: d.send,
    logger,
    mcpServer: {
      command: mcpBin.command,
      args: mcpBin.args,
      env: { PATCH_HOST_SOCKET: config.socketPath },
    },
    chatToken: (chatId, epoch, restricted) =>
      chatToken(d.chatTokenSecret, chatId, epoch, restricted),
    preprocessInput: (req) => {
      const meetingBlock = d.meetings()?.contextFor(req.chatId);
      if (meetingBlock !== undefined) {
        return meetingBlock + (req.voicePrefix ? `${req.voicePrefix}${req.message}` : req.message);
      }
      return undefined;
    },
    sleepGuard: d.sleepGuard,
    darkWake: d.darkWake,
    userEnv: d.userEnv,
    onDrawnTurnStarted: (chatId, localId) => {
      d.voiceReplies.turnStarted(chatId, localId);
      d.chatVoice.handoffStarted({ chatId, handoffId: localId });
    },
    // Mirror each chat's TodoWrite list onto chat state; pending items fire as a fresh `[todo]` turn.
    autoAdvanceTodos: true,
    checkAgentResponseHooks: true,
    // spec/06 § Bounded context — persisted global preference.
    managerContextWindow: settings.managerContextWindow,
    directCallNote: (chatId) =>
      d.isDirectCall(chatId) ? prompts.text('voice.direct-call-reply') : undefined,
    turnSpokenInCall: (chatId) => d.chatVoice.turnSpokenInCall(chatId),
    openChatsRoster: () => d.voiceLookup.openChatsRoster(MANAGER_CHAT_ID),
    onRateLimit: (chatId, scope, window) => {
      const accountId = daemon.accountRunningOn(chatId);
      if (accountId !== undefined) claudeAccounts.usage.observeFromTurn(accountId, scope, window);
    },
    onTurnEnd: (_chatId, accountId) => {
      if (accountId !== undefined) void claudeAccounts.usage.refreshAfterTurn(accountId);
    },
    // Computer use is off until granted; Always allow persists to host.json.
    computerUse: {
      alwaysAllowed: () => hostState.get().computerUseAlwaysAllowed === true,
      setAlwaysAllowed: () => hostState.update({ computerUseAlwaysAllowed: true }),
    },
    screen: {
      driver: createScreenDriver({
        platform: process.platform,
        logger,
        stateDir: join(config.patchHome, 'screen'),
        enabled: () => (hostState.get().screenControl ?? 'ask') !== 'disabled',
      }),
      mode: () => hostState.get().screenControl ?? 'ask',
      setMode: (mode) => {
        hostState.update({ screenControl: mode });
        d.screenModeChanged();
      },
      experimental: () => settings.experimentalComputerUse,
    },
    appBrowser: appBrowserLink({
      home: homedir(),
      logger: logger.child({ component: 'app-browser' }),
    }),
  });
  return daemon;
}
