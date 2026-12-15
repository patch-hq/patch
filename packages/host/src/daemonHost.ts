import { folderAccountFor } from './folderAccount.js';
import { createScreenDriver } from './screen/index.js';
import type { Logger } from 'pino';
import { prompts } from './promptStore.js';
import type { HostConfig } from './config.js';
import type { HostSettings } from './hostSettings.js';
import type { AcpRegistry } from './acpRegistry.js';
import type { ChatVoice } from './audio/chatVoice.js';
import type { createChatLookup } from './audio/chatLookup.js';
import { CodexAccounts } from './codexAccounts.js';
import { discoverClaudeMcpServers, unsupportedClaudeMcpEntries } from './claudeConfigMcp.js';
import { ModelEndpointRegistry } from './modelEndpoints.js';
import { resolveDurableTurns, resolveMcpServer } from './bootResolve.js';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { Daemon } from './chatRunner.js';
import { SharedMcpPool } from './sharedMcp.js';
import { agentHeldSession, createClaudeSessionProbe, type SessionProbe } from './history.js';
import type { ProviderId } from '@patch/wire';
import { providerForSessionId } from '@patch/wire';
import { isRetiredLocalSessionId } from '@patch/wire';
import { type SdkBackend } from './sdkBackend.js';
import type { MeetingManager } from './meeting.js';
import { ClaudeAccounts } from './accounts/claudeAccounts.js';
import { localKeyPath } from './localKey.js';
import { ModelCatalog } from './modelCatalog.js';
import { HostStateStore } from './hostState.js';
import { createAiJobs } from './aiJobs.js';
import { appBrowserLink } from './appBrowser.js';
import { createVoiceReplyBridge } from './audio/replyBridge.js';
import type { LinkPort } from './linkPort.js';
import { MANAGER_CHAT_ID } from './audio/chatLookup.js';

// The Daemon, built from the host's services: what it runs a chat on, how it names and judges one,
// what its agents may call, and what it tells the server.

const retiredLocalHistoryDir = (patchHome: string): string => join(patchHome, 'local-history');

type DaemonOptions = ConstructorParameters<typeof Daemon>[0];

export interface DaemonHostDeps extends Pick<LinkPort, 'emit' | 'send'> {
  hostId: string;
  config: HostConfig;
  logger: Logger;
  localKey: string;
  settings: HostSettings;
  hostState: Pick<HostStateStore, 'get' | 'update'>;
  metaStore: DaemonOptions['metaStore'];
  accountService: DaemonOptions['accountService'];
  sleepGuard: DaemonOptions['sleepGuard'];
  darkWake: DaemonOptions['darkWake'];
  userEnv: DaemonOptions['userEnv'];
  routedBackend: SdkBackend;
  codexSessions: SessionProbe;
  modelCatalog: ModelCatalog;
  codexAccounts: CodexAccounts;
  modelEndpoints: ModelEndpointRegistry;
  acpRegistry: AcpRegistry;
  claudeAccounts: Pick<ClaudeAccounts, 'usage'>;
  aiJobs: ReturnType<typeof createAiJobs>;
  voiceReplies: Pick<ReturnType<typeof createVoiceReplyBridge>, 'turnStarted'>;
  chatVoice: Pick<ChatVoice, 'handoffStarted' | 'turnSpokenInCall'>;
  voiceLookup: Pick<ReturnType<typeof createChatLookup>, 'openChatsRoster'>;
  isDirectCall: (chatId: string) => boolean;
  meetings: () => Pick<MeetingManager, 'contextFor'> | undefined;
}

export function createDaemon(d: DaemonHostDeps): Daemon {
  const { hostId, config, logger, localKey, settings, hostState, metaStore, accountService } = d;
  const { routedBackend, codexSessions, modelCatalog, codexAccounts } = d;
  const { modelEndpoints, acpRegistry, claudeAccounts, aiJobs } = d;
  const mcpBin = resolveMcpServer(logger);
  const durableTurns = resolveDurableTurns(config);
  const daemon: Daemon = new Daemon({
    ...(durableTurns ? { durableTurns } : {}),
    hostId: hostId,
    hostName: () => settings.hostName,
    defaultModel: () => settings.defaultModel,
    agentDefaultModel: () => settings.agentDefaultModel,
    folderAccount: (folder, model) =>
      folderAccountFor(
        settings.folderAccounts,
        hostId,
        folder,
        accountService.heldAccounts(model).map((a) => a.id),
      ),
    // A mid-chat model change is checked against the model list this host offers.
    knownModelIds: async () => {
      const results = await Promise.allSettled([
        modelCatalog.get().then((r) => r.models),
        codexAccounts.models(),
        ...modelEndpoints.list().map((e) => modelEndpoints.models(e)),
        acpRegistry.models().then((r) => r.models),
      ]);
      const models = results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
      if (!models.length)
        throw new Error(
          results.map((r) => (r.status === 'rejected' ? String(r.reason) : '')).join('; '),
        );
      return new Set(models.map((m) => m.id));
    },
    ...(hostState.get().permissionModeDefault !== undefined
      ? { permissionModeDefault: hostState.get().permissionModeDefault }
      : {}),
    metaStore,
    sdkBackend: routedBackend,
    sdkBackendKind: config.sdkBackend,
    ...(config.sdkBackend === 'real'
      ? { sharedMcp: new SharedMcpPool({ stateFile: join(config.patchHome, 'shared-mcp.json') }) }
      : {}),
    // Whether a chat's provider session can still be resumed, asked of its provider.
    sessionStoreRoot: config.claudeProjectsRoot,
    discoverMcpServers: (folder) => {
      for (const u of unsupportedClaudeMcpEntries(folder)) {
        logger.warn({ server: u.name, reason: u.reason }, 'Claude MCP entry not loaded by Patch');
      }
      return discoverClaudeMcpServers(folder);
    },
    sessionProbe: (() => {
      const probes: Record<ProviderId, SessionProbe> = {
        claude: createClaudeSessionProbe({ claudeProjectsRoot: config.claudeProjectsRoot }),
        codex: codexSessions,
        acp: agentHeldSession,
      };
      const retiredLocal: SessionProbe = {
        hasSession: ({ sessionId }) =>
          existsSync(join(retiredLocalHistoryDir(config.patchHome), `${sessionId}.jsonl`)),
      };
      return {
        hasSession: (o) =>
          (isRetiredLocalSessionId(o.sessionId)
            ? retiredLocal
            : probes[providerForSessionId(o.sessionId)!]
          ).hasSession(o),
      };
    })(),
    // OAuth gate: a no-op under SDK_BACKEND=mock; routed through the account with credit.
    accountService,
    generateTitle: aiJobs.generateTitle,
    evaluateGoal: aiJobs.evaluateGoal,
    draftGoal: aiJobs.draftGoal,
    summarizeToolRun: aiJobs.summarizeToolRun,
    summarizeBranchSendBack: aiJobs.summarizeBranchSendBack,
    emit: d.emit,
    recordOnly: d.send,
    logger,
    mcpServer: {
      command: mcpBin.command,
      args: mcpBin.args,
      env: {
        PATCH_HOST_SOCKET: config.socketPath,
        PATCH_DAEMON_SOCKET: config.socketPath,
        PATCH_DAEMON_LOCAL_KEY: localKey,
        PATCH_DAEMON_LOCAL_KEY_FILE: localKeyPath(config.patchHome),
      },
    },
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
      setMode: (mode) => hostState.update({ screenControl: mode }),
      experimental: () => settings.experimentalComputerUse,
    },
    appBrowser: appBrowserLink({
      home: homedir(),
      logger: logger.child({ component: 'app-browser' }),
    }),
  });
  return daemon;
}
