import { clipToBase64, runCallAction, type CallAction } from '../calls/callAction.js';
import type { ClipOutcome } from '../audio/server.js';
import { join } from 'node:path';
import type { Logger } from 'pino';
import { createDeviceLogPuller } from '../deviceLog.js';
import { prompts } from '../promptStore.js';
import { buildControl } from '../control/app.js';
import type { ControlDeps as ControlSocketDeps } from '../control/deps.js';
import { listenOnSocket, localHostControls } from '../controlHost.js';
import type { ChatVoice } from '../audio/chatVoice.js';
import type { AudioServerHandle } from '../audio/server.js';
import type { createRemoteHost } from '../link/remoteHost.js';
import type { createServerAsk } from '../serverAsk.js';
import type { ServerApiClient } from '../accountsClient.js';
import type { Asking } from '../permission/asking.js';
import type { ApprovalGate } from '../permission/gate.js';
import type { createServerLink } from '../serverLink.js';
import type { assembleAccounts } from './accounts.js';
import type { assembleLink } from './link.js';
import type { ClaudeAccounts, HostSettings, Lifecycle } from './types.js';

type Host = Parameters<typeof localHostControls>[0];

export interface ControlDeps {
  socketPath: string;
  patchHome: string;
  logger: Logger;
  lifecycle: Lifecycle;
  settings: HostSettings;
  localKey: ControlSocketDeps['localKey'];
  chatTokenSecret: ControlSocketDeps['chatTokenSecret'];
  serverRefusal: () => string | undefined;
  daemon: ControlSocketDeps['daemon'];
  emit: ControlSocketDeps['emitWire'];
  serverLink: ReturnType<typeof createServerLink>;
  meetings: { agentEdit: ControlSocketDeps['meetingAgentEdit'] };
  describeHost: Host['describe'];
  folderRegistry: Host['folderRegistry'];
  hostOps: Host['hostOps'];
  components: Host['components'];
  selfUpdate: Host['selfUpdate'];
  claudeAccounts: ClaudeAccounts;
  accounts: ReturnType<typeof assembleAccounts>;
  linked: ReturnType<typeof assembleLink>;
  remote: ReturnType<typeof createRemoteHost>;
  gate: ApprovalGate;
  serverAsk: ReturnType<typeof createServerAsk>;
  serverApiClient: ServerApiClient;
  audioServer: () => AudioServerHandle | undefined;
  chatVoice: ChatVoice;
  /** POST /stop; the shutdown closure exists only after the control socket is up. */
  onShutdown: (askedBy?: string) => void;
}

/** The control area: the agent-tool HTTP server on the local socket, over everything the host built. */
export async function assembleControl(d: ControlDeps) {
  const { socketPath, logger, lifecycle, settings, localKey, daemon, emit } = d;
  const { describeHost, folderRegistry, hostOps, components } = d;
  const { selfUpdate, claudeAccounts, remote, serverAsk, serverApiClient } = d;
  const { modelCatalog, accountService } = d.accounts;
  const {
    jobs,
    webhooks,
    artifactPublisher,
    artifactData,
    padClient,
    accountsClient,
    serverEventsClient,
  } = d.linked;
  const { spawnViaServer, peekFromServer, historyFromServer } = remote;
  const { sendToViaServer, stopViaServer, snoozeViaServer, callActionViaServer } = remote;
  const audioServer = d.audioServer;
  const meetings = d.meetings;
  const link = d.serverLink;
  const actOnCall = async (
    sourceChatId: string,
    targetChatId: string,
    action: CallAction,
    asking: Asking,
  ): Promise<string> => {
    const here = await runCallAction(
      { targetChatId, action },
      { chatVoice: d.chatVoice, audioServer },
    );
    // A chat's call is run by the chat's host, so for a chat here that is the whole answer. A line to
    // say goes to the call the user is on, whichever chat that is.
    const answered =
      here !== 'no_call' || (action.kind !== 'say' && daemon.chatState.has(targetChatId));
    return !answered
      ? await callActionViaServer({ sourceChatId, targetChatId, action }, asking)
      : here;
  };
  const app = await buildControl({
    toolPromptOverrides: () => prompts.editsWithPrefix('tool.', 'tools.'),
    logger: true,
    accessLog: { path: join(d.patchHome, 'logs', 'access.log'), logger },
    deviceLogs: createDeviceLogPuller({
      serverApi: serverApiClient.request,
      patchHome: d.patchHome,
    }),
    daemon,
    gate: d.gate,
    localKey,
    chatTokenSecret: d.chatTokenSecret,
    serverRefusal: d.serverRefusal,
    jobs,
    webhooks,
    host: localHostControls({
      describe: describeHost,
      emit,
      folderRegistry,
      hostOps,
      claudeAccounts,
      modelCatalog,
      components,
      selfUpdate,
      logger,
    }),
    // spec/03 § Cross-chat tools — spawn, send and stop go through the server to the
    // owning host, this one included, and resolve on its answer.
    spawnViaServer,
    // The account-wide chat list (every host's chats, each naming its own).
    listAccountChats: serverAsk.accountChats,
    searchAccountChats: serverAsk.searchChats,
    timers: serverAsk.timers,
    screens: serverAsk.screens,
    // `patch_activity` — the user's own messages (gathered by the server from every host's chat logs) and, on request, chat dwell sessions.
    getActivity: serverAsk.activity,
    getHostLog: serverAsk.hostLog,
    // spec/03 § Cross-chat tools — patch_peek/patch_history read the server's record.
    peekFromServer,
    historyFromServer,
    sendToViaServer,
    stopViaServer,
    snoozeViaServer,
    // An open app call takes the message as speech instead of a ring; read lazily, the audio server starts later.
    // The call may be run by any host: this one first, then whichever the server finds.
    interruptOpenCall: async (chatId, text, callerChatId, asking) =>
      (await actOnCall(callerChatId, chatId, { kind: 'say', text }, asking)) === 'said',
    endOpenCall: async (chatId, goodbye, callerChatId, asking) =>
      (await actOnCall(
        callerChatId,
        chatId,
        { kind: 'end', ...(goodbye !== undefined ? { goodbye } : {}) },
        asking,
      )) === 'ended',
    playCallClip: async (chatId, pcm24, callerChatId, asking) =>
      (await actOnCall(
        callerChatId,
        chatId,
        { kind: 'play', pcm24: clipToBase64(pcm24) },
        asking,
      )) as ClipOutcome,
    callChatNamed: (fromChatId: string, chat: string) => d.chatVoice.chatNamed(fromChatId, chat),
    switchOpenCall: (fromChatId, chat, message, callerChatId, asking) =>
      d.chatVoice.moveCall(callerChatId, fromChatId, chat, message, asking),
    agentsCanCall: () => settings.agentsCanCall,
    emitWire: emit,
    experimentalPhoneControl: () => settings.experimentalPhoneControl,
    publishArtifact: artifactPublisher.publish,
    artifactData,
    padRequest: padClient.request,
    accountsRpc: accountsClient.request,
    serverApi: serverApiClient.request,
    serverEvents: serverEventsClient,
    heldAccounts: accountService.heldAccounts,
    meetingAgentEdit: (chatId, edit) => meetings.agentEdit(chatId, edit),
    // Live link diagnostics + spec/12 link-drop control on the control UDS.
    serverLink: link,
    onShutdown: d.onShutdown,
  });
  lifecycle.own('control socket', 'transport', () => app.close());
  await listenOnSocket(app, socketPath, logger);
  return app;
}
