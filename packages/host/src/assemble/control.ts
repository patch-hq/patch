import type { Logger } from 'pino';
import { buildControl } from '../control/app.js';
import type { ControlDeps as ControlSocketDeps } from '../control/deps.js';
import { listenOnSocket, localHostControls } from '../controlHost.js';
import type { AudioServerHandle } from '../audio/server.js';
import type { LinkGreeting } from '../link/greeting.js';
import type { createRemoteHost } from '../link/remoteHost.js';
import type { createServerAsk } from '../serverAsk.js';
import type { ServerApiClient } from '../accountsClient.js';
import type { createServerLink } from '../serverLink.js';
import { toolLogEvent } from '../toolLog.js';
import type { assembleAccounts } from './accounts.js';
import type { assembleLink } from './link.js';
import type { ClaudeAccounts, HostSettings, Lifecycle } from './types.js';

type Host = Parameters<typeof localHostControls>[0];

export interface ControlDeps {
  hostId: string;
  socketPath: string;
  logger: Logger;
  lifecycle: Lifecycle;
  settings: HostSettings;
  localKey: ControlSocketDeps['localKey'];
  daemon: ControlSocketDeps['daemon'];
  emit: ControlSocketDeps['emitWire'];
  serverLink: ReturnType<typeof createServerLink>;
  meetings: { agentEdit: ControlSocketDeps['meetingAgentEdit'] };
  describeHost: Host['describe'];
  folderRegistry: Host['folderRegistry'];
  hostOps: Host['hostOps'];
  claudeSettingsSnapshot: Host['claudeSettingsSnapshot'];
  components: Host['components'];
  selfUpdate: Host['selfUpdate'];
  claudeAccounts: ClaudeAccounts;
  accounts: ReturnType<typeof assembleAccounts>;
  linked: ReturnType<typeof assembleLink>;
  greeting: LinkGreeting;
  remote: ReturnType<typeof createRemoteHost>;
  serverAsk: ReturnType<typeof createServerAsk>;
  serverApiClient: ServerApiClient;
  audioServer: () => AudioServerHandle | undefined;
  /** POST /stop; the shutdown closure exists only after the control socket is up. */
  onShutdown: () => void;
}

/** The control area: the agent-tool HTTP server on the local socket, over everything the host built. */
export async function assembleControl(d: ControlDeps) {
  const { hostId: selfHostId, socketPath, logger, lifecycle, settings, localKey, daemon, emit } = d;
  const { describeHost, folderRegistry, hostOps, claudeSettingsSnapshot, components } = d;
  const { selfUpdate, claudeAccounts, greeting, remote, serverAsk, serverApiClient } = d;
  const { codexAccounts, modelCatalog, modelEndpoints, accountService, acp } = d.accounts;
  const { jobs, artifactPublisher, padClient, accountsClient, serverEventsClient } = d.linked;
  const { spawnOnRemoteHost, peekFromServer, historyFromServer } = remote;
  const { sendToRemoteChat, stopRemoteChat } = remote;
  const acpRegistry = acp.registry;
  const audioServer = d.audioServer;
  const meetings = d.meetings;
  const link = d.serverLink;
  const app = await buildControl({
    toolPromptOverrides: () => settings.toolPromptOverrides,
    logger: true,
    daemon,
    localKey,
    jobs,
    host: localHostControls({
      describe: describeHost,
      emit,
      folderRegistry,
      hostOps,
      claudeSettingsSnapshot,
      claudeAccounts,
      modelCatalog,
      codexAccounts,
      modelEndpoints,
      acpRegistry,
      components,
      selfUpdate,
      logger,
    }),
    // A spawn naming a host that is down fails inside the turn instead of buffering.
    isHostOnline: (hostId: string) => hostId === selfHostId || greeting.onlineHosts.has(hostId),
    // spec/03 § Cross-chat tools — a spawn on ANOTHER host resolves on that
    // host's own answer, so a refusal there fails the tool call here.
    spawnOnRemoteHost,
    // The account-wide chat list (every host's chats, each naming its own).
    listAccountChats: serverAsk.accountChats,
    searchAccountChats: serverAsk.searchChats,
    timers: serverAsk.timers,
    screens: serverAsk.screens,
    // `patch_activity` — the user's own messages (gathered by the server from every host's chat logs) and, on request, chat dwell sessions.
    getActivity: serverAsk.activity,
    // spec/03 § Cross-chat tools — patch_peek/patch_history read the server's
    // record; send_to/stop to a chat on another host go to its owner.
    runsManager: () => settings.runsManager,
    peekFromServer,
    historyFromServer,
    sendToRemoteChat,
    stopRemoteChat,
    // An open app call takes the message as speech instead of a ring; read lazily, the audio server starts later.
    interruptOpenCall: (text: string) => audioServer()?.interruptOpenCall(text) ?? false,
    endOpenCall: async (chatId: string, goodbye?: string) =>
      (await audioServer()?.endOpenCall(chatId, goodbye)) ?? false,
    agentsCanCall: () => settings.agentsCanCall,
    emitWire: emit,
    experimentalPhoneControl: () => settings.experimentalPhoneControl,
    publishArtifact: artifactPublisher.publish,
    padRequest: padClient.request,
    accountsRpc: accountsClient.request,
    serverApi: serverApiClient.request,
    serverEvents: serverEventsClient,
    heldAccounts: accountService.heldAccounts,
    meetingAgentEdit: (chatId, edit) => meetings.agentEdit(chatId, edit),
    // Live link diagnostics + spec/12 link-drop control on the control UDS.
    serverLink: link,
    onShutdown: d.onShutdown,
    toolLogger: (entry) => {
      logger.info(entry, 'cross-chat tool call');
      link.send(toolLogEvent({ ts: Date.now(), ...entry }));
    },
  });
  lifecycle.own('control socket', 'transport', () => app.close());
  await listenOnSocket(app, socketPath, logger);
  return app;
}
