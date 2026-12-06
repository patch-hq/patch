import type { Logger } from 'pino';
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
import { agentHeldSession, createClaudeSessionProbe, type SessionProbe } from './history.js';
import type { WireEvent, ProviderId } from '@patch/wire';
import { providerForSessionId } from '@patch/wire';
import { QueuePullClient } from './queuePull.js';
import { isRetiredLocalSessionId } from '@patch/wire';
import { type SdkBackend } from './sdkBackend.js';
import type { MeetingManager } from './meeting.js';
import { ClaudeAccounts } from './accounts/claudeAccounts.js';
import { localKeyPath } from './localKey.js';
import { ModelCatalog } from './modelCatalog.js';
import { HostStateStore } from './hostState.js';
import { createAiJobs } from './aiJobs.js';
import { appBrowserLink } from './appBrowser.js';
import { type SecretsStore } from './secrets.js';
import { createVoiceReplyBridge } from './audio/replyBridge.js';
import { MANAGER_CHAT_ID } from './audio/chatLookup.js';

// The Daemon, built from the host's services: what it runs a chat on, how it names and judges one,
// what its agents may call, and what it tells the server.

const retiredLocalHistoryDir = (patchHome: string): string => join(patchHome, 'local-history');

type DaemonOptions = ConstructorParameters<typeof Daemon>[0];

export interface DaemonHostDeps {
  hostId: string;
  config: HostConfig;
  logger: Logger;
  localKey: string;
  settings: HostSettings;
  hostState: Pick<HostStateStore, 'get' | 'update'>;
  metaStore: DaemonOptions['metaStore'];
  accountService: DaemonOptions['accountService'];
  sleepGuard: DaemonOptions['sleepGuard'];
  sleepWatch: DaemonOptions['sleepWatch'];
  routedBackend: SdkBackend;
  secretsStore: SecretsStore;
  codexSessions: SessionProbe;
  modelCatalog: ModelCatalog;
  codexAccounts: CodexAccounts;
  modelEndpoints: ModelEndpointRegistry;
  acpRegistry: AcpRegistry;
  claudeAccounts: Pick<ClaudeAccounts, 'usage'>;
  aiJobs: ReturnType<typeof createAiJobs>;
  queuePull: Pick<QueuePullClient, 'pull'>;
  voiceReplies: Pick<ReturnType<typeof createVoiceReplyBridge>, 'turnStarted'>;
  chatVoice: Pick<ChatVoice, 'handoffStarted'>;
  voiceLookup: Pick<ReturnType<typeof createChatLookup>, 'openChatsRoster'>;
  isDirectCall: (chatId: string) => boolean;
  peekFromServer: DaemonOptions['peekRemoteChat'];
  meetings: () => Pick<MeetingManager, 'contextFor'> | undefined;
  emit: (event: WireEvent) => void;
  send: (event: WireEvent) => void;
}

export function createDaemon(d: DaemonHostDeps): Daemon {
  const { hostId, config, logger, localKey, settings, hostState, metaStore, accountService } = d;
  const { routedBackend, secretsStore, codexSessions, modelCatalog, codexAccounts } = d;
  const { modelEndpoints, acpRegistry, claudeAccounts, aiJobs } = d;
  const mcpBin = resolveMcpServer(logger);
  const durableTurns = resolveDurableTurns(config);
  const daemon: Daemon = new Daemon({
    ...(durableTurns ? { durableTurns } : {}),
    pullQueued: (chatId) => d.queuePull.pull(chatId),
    hostId: hostId,
    hostName: () => settings.hostName,
    // spec/04 § Spawn — a spawn naming no model takes THIS host's last-used
    // model, and every spawn that names one sets it.
    defaultModel: () => settings.defaultModel,
    agentDefaultModel: () => settings.agentDefaultModel,
    // spec/04 § Model — a mid-chat model change is checked against the model
    // list THIS host actually offers, so an id it cannot run is refused
    // naming it rather than handed to the backend to fail obscurely later. The
    // catalogue is cached (6h TTL), so this is a memory read in the normal case.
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
    // This host's DEFAULT permission mode, as last set from a surface
    // (`host.settings`). Persisted, so the setting is not silently undone by a
    // restart.
    ...(hostState.get().permissionModeDefault !== undefined
      ? { permissionModeDefault: hostState.get().permissionModeDefault }
      : {}),
    metaStore,
    sdkBackend: routedBackend,
    sdkBackendKind: config.sdkBackend,
    // Whether a chat's provider session can still be resumed, asked of the
    // chat's own provider. Claude's probe looks at the SAME root the SDK backend
    // writes to (real: ~/.claude/projects; mock: an isolated per-home dir).
    // Where Claude Code keeps sessions shared across chats: the SAME root the
    // SDK backend writes to (real: ~/.claude/projects; mock: per-home dir).
    sessionStoreRoot: config.claudeProjectsRoot,
    // The user's own MCP servers for a folder, from Claude Code's config,
    // shared into every chat's turns whatever its provider.
    discoverMcpServers: (folder) => {
      for (const u of unsupportedClaudeMcpEntries(folder)) {
        logger.warn({ server: u.name, reason: u.reason }, 'Claude MCP entry not loaded by Patch');
      }
      return discoverClaudeMcpServers(folder);
    },
    secrets: (key) => secretsStore.get(key),
    sessionProbe: (() => {
      const probes: Record<ProviderId, SessionProbe> = {
        claude: createClaudeSessionProbe({ claudeProjectsRoot: config.claudeProjectsRoot }),
        codex: codexSessions,
        acp: agentHeldSession,
      };
      // A chat on the retired local-model loop keeps the session it had, so
      // host cleanup never takes it for lost; it cannot run another turn.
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
    // OAuth gate (spec/10-auth.md): the gate protects the real SDK path only;
    // under SDK_BACKEND=mock it is a no-op so local-dev / the test stack can
    // exercise agent behaviour without a real `claude login`.
    // Routed through the account that has credit, so a spent account is not
    // something every chat has to discover by failing on it.
    accountService,
    generateTitle: aiJobs.generateTitle,
    evaluateGoal: aiJobs.evaluateGoal,
    draftGoal: aiJobs.draftGoal,
    summarizeToolRun: aiJobs.summarizeToolRun,
    summarizeBranchSendBack: aiJobs.summarizeBranchSendBack,
    // spec/06 § Session rotation — the handoff digest a scheduled rotation
    // asks the outgoing special-thread session to write for itself before
    // it's retired.
    // spec/06 § Finished chats — a finished chat on another host is read
    // through the same relay `patch_peek` uses.
    peekRemoteChat: d.peekFromServer,
    emit: d.emit,
    // A side branch's entries go to the server's record only: never through the
    // observers above (spec/04 § Parallel branches).
    recordOnly: d.send,
    logger,
    mcpServer: {
      command: mcpBin.command,
      args: mcpBin.args,
      env: {
        PATCH_HOST_SOCKET: config.socketPath,
        PATCH_DAEMON_SOCKET: config.socketPath,
        // The child presents this as a Bearer on every socket call (spec/02
        // § MCP server). It is handed over in the environment the host sets,
        // which is also how the host knows the child is one it started —
        // identity is plumbing, not the key.
        PATCH_DAEMON_LOCAL_KEY: localKey,
        // The child outlives a host restart (which rotates the key), so it
        // re-reads the current key from here on every call.
        PATCH_DAEMON_LOCAL_KEY_FILE: localKeyPath(config.patchHome),
        // PATCH_CHAT_ID is injected per-query in chatRunner.runQuery —
        // the MCP child needs the *current* chatId, not a static one.
        // See group 10 BLOCKER A.2.
      },
    },
    preprocessInput: (req) => {
      // Meeting mode: the panel and any transcript the model has not seen ride in
      // front of the user's turn as a note, its own entry in the record.
      const meetingBlock = d.meetings()?.contextFor(req.chatId);
      if (meetingBlock !== undefined) {
        return meetingBlock + (req.voicePrefix ? `${req.voicePrefix}${req.message}` : req.message);
      }
      return undefined;
    },
    sleepGuard: d.sleepGuard,
    sleepWatch: d.sleepWatch,
    onDrawnTurnStarted: (chatId, localId) => {
      d.voiceReplies.turnStarted(chatId, localId);
      d.chatVoice.handoffStarted({ chatId, handoffId: localId });
    },
    // patch/todo.md § Features to add — "todo list": mirror each chat's native
    // TodoWrite list onto chat state and, when a turn settles with items still
    // pending, fire the next one back as a fresh `[todo]` turn so the agent works
    // its list one focused item at a time instead of getting distracted.
    autoAdvanceTodos: true,
    // spec/20-hooks.md § On the agent's response — check `agent_response`
    // hooks after every turn settles.
    checkAgentResponseHooks: true,
    // spec/06 § Bounded context — persisted global preference.
    managerContextWindow: settings.managerContextWindow,
    directCallNote: (chatId) =>
      d.isDirectCall(chatId) ? settings.voiceDirectCallReply : undefined,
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
    // spec/02 § Browser — In the Patch app: when the app is installed on this
    // host, the agent's browser lives in it.
    appBrowser: appBrowserLink({
      home: homedir(),
      logger: logger.child({ component: 'app-browser' }),
    }),
  });
  return daemon;
}
