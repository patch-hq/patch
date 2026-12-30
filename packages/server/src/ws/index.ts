import { makeRefuseAway } from '../host-away-refusal.js';
import { RESTRICTING_PROTOCOL } from '../jobs/outside-access.js';
import type { Peer } from '../edge/index.js';
import type WebSocket from 'ws';
import type { SurfaceConnections } from '../areas/connections.js';
import type { DeviceNetworks } from '../device-networks.js';
import { WsHub, type WsHubDeps } from '../ws-hub.js';
import { ChatStateRelay } from './chat-state.js';
import { onConnect } from './connection.js';
import { HostFrames } from './host-frames/index.js';
import { HostHello } from './host-hello.js';
import { HostPresence } from './host-presence.js';
import { HostReports } from './host-reports.js';
import { OpenFiles } from './open-files.js';
import { authenticate } from './hello.js';
import { ChatHistory } from './history.js';
import { CallRelay } from './call-relay.js';
import { CallSwitcher } from './call-switch.js';
import { fanOutStoreChanges } from './store-fanout.js';
import { SurfaceFrames } from './surface-frames/index.js';
import { TerminalRoutes } from './terminal-routes.js';
import { TooOldLog } from './too-old-log.js';

/** What the hub is handed from the other areas rather than building itself. */
export interface WsHubPorts {
  connections: SurfaceConnections;
  networks: DeviceNetworks;
}

/** The pieces behind a hub, for tests that drive one directly. */
export interface WsPieces {
  hub: WsHub;
  surfaceFrames: SurfaceFrames;
  hostFrames: HostFrames;
  hostPresence: HostPresence;
  terminals: TerminalRoutes;
  history: ChatHistory;
  connect: (socket: WebSocket, reqId: string, peer: Peer) => void;
}

export function assembleWsHub(deps: WsHubDeps, ports: WsHubPorts): WsPieces {
  const { connections, networks } = ports;
  const { logger, registry, presence, hostLink, hostAsks, chatState } = deps;

  const reports = new HostReports({
    registry,
    hostLink,
    connections,
    ...(deps.serverVersion ? { serverVersion: deps.serverVersion } : {}),
    ...(deps.hostStrain ? { strain: deps.hostStrain } : {}),
  });
  const refuseAway = makeRefuseAway(registry, chatState);
  const calls: CallRelay = new CallRelay({
    logger,
    switchTo: (surface, to) => {
      callSwitcher.fromSurface(surface, to).catch((err: Error) => {
        logger.error({ err: err.message, ...to }, 'calls: a move failed');
        connections.sendToSurface(surface.surfaceId, {
          type: 'call.refused',
          ...to,
          message: 'Something went wrong on the Patch server, so the call stays where it is.',
        });
      });
    },
    sendToAll: (event) => connections.sendToAll(event),
    onMissed: (record) => deps.onCallMissed?.(record),
    onRingEnded: (record) => deps.onCallRingEnded?.(record),
    sendToHost: (hostId, surfaceId, event) => hostLink.sendTo(hostId, surfaceId, event),
    hostOfChat: async (chatId) => (await chatState.open(chatId))?.hostId,
    onRecordsChanged: () => connections.surfaceCalls.recordsChanged(),
    ...(deps.callsPath !== undefined ? { path: deps.callsPath } : {}),
  });
  const callSwitcher = new CallSwitcher({
    logger,
    calls,
    chat: async (chatId) => await chatState.open(chatId),
    isOnline: (hostId) => hostLink.isOnline(hostId),
    callMoves: (hostId) => reports.callMoves(hostId),
    restricts: (hostId) => (hostLink.protocolOf(hostId) ?? 0) >= RESTRICTING_PROTOCOL,
    permissions: deps.permissions.permissions,
    hostDescribed: (hostId) => reports.hostDescribed(hostId),
    hostLabel: (hostId) => registry.hostLabel(hostId),
    refuseAway,
    hostAsks,
    sendToHost: (hostId, event) => hostLink.sendTo(hostId, 'server', event),
    sendToSurface: (surfaceId, event) => connections.sendToSurface(surfaceId, event),
  });
  connections.surfaceCalls.readRecordsFrom(() => calls.records());
  const terminals = new TerminalRoutes({ connections, lossWindowMs: deps.terminalLossWindowMs });
  const openFiles = new OpenFiles(hostLink);
  const history = new ChatHistory({
    logger,
    chatState,
    records: deps.records,
    queueTracker: deps.queueTracker,
  });
  const chatRelay = new ChatStateRelay({
    logger,
    chatState,
    hostLink,
    connections,
  });
  const hostPresence = new HostPresence({
    logger,
    registry,
    hostLink,
    chatState,
    connections,
    reports,
    terminals,
    history,
    calls,
    hostAway: deps.hostAway,
    hostOfflineReason: deps.hostOfflineReason,
    onChatLinkLost: deps.onChatLinkLost,
  });

  const hostFrames = new HostFrames({
    logger,
    connections,
    chatState,
    ingest: deps.ingest,
    presence: hostPresence,
    calls,
    callSwitcher,
    reports,
    terminals,
    history,
  });

  const surfaceFrames = new SurfaceFrames({
    logger,
    registry,
    refuseAway,
    presence,
    activity: deps.activity,
    speechEngines: deps.speechEngines,
    onHostSleep: deps.onHostSleep,
    hostLink,
    chatState,
    records: deps.records,
    roster: deps.roster,
    composerDrafts: deps.composerDrafts,
    onChatOpened: deps.onChatOpened,
    voiceTrustedDevices: deps.voiceTrustedDevices ?? (() => []),
    sensitiveAnswers: deps.permissions.answers,
    serverQueue: deps.serverQueue,
    connections,
    hostPresence,
    idGenerator: deps.idGenerator,
    history,
    viewPosition: deps.viewPosition,
    listView: deps.listView,
    newChatDrafts: deps.newChatDrafts,
    tasks: deps.tasks,
    reports,
    terminals,
    openFiles,
    calls,
    surfaceCalls: connections.surfaceCalls,
  });

  const hostHello = new HostHello({
    registry,
    reports,
    hostPresence,
    attachHost: deps.attachHost,
    serverVersion: deps.serverVersion,
    publishedHost: deps.publishedHost,
    autoUpdateHosts: deps.autoUpdateHosts,
  });
  const tooOld = new TooOldLog();
  const connect = (socket: WebSocket, reqId: string, peer: Peer): void =>
    onConnect(
      {
        logger,
        connections,
        networks,
        presence,
        tooOld,
        calls,
        openFiles,
        surfaceFrames,
        helloTimeoutMs: deps.helloTimeoutMs,
        surfaceKeepalive: deps.surfaceKeepalive,
        nowSec: deps.nowSec,
        authenticate: (sock, hello, log, prove) =>
          authenticate(
            {
              logger,
              registry,
              presence,
              connections,
              hostHello,
              tooOld,
              nowSec: deps.nowSec,
              hostLink,
              reports,
              hostPresence,
              calls,
              composerDrafts: deps.composerDrafts,
              composerAttachments: deps.composerAttachments,
              viewPosition: deps.viewPosition,
              listView: deps.listView,
              newChatDrafts: deps.newChatDrafts,
              tasks: deps.tasks,
              agentReports: deps.agentReports,
              newChatAttachments: deps.newChatAttachments,
              accountFeed: true,
              getAppVersion: deps.getAppVersion,
              serverVersion: deps.serverVersion,
              sharedSettings: deps.sharedSettings,
              timersSnapshot: deps.timersSnapshot,
              cardsSnapshot: deps.cardsSnapshot,
              serverMove: deps.serverMove,
            },
            sock,
            hello,
            log,
            prove,
          ),
      },
      socket,
      reqId,
      peer,
    );

  const unsubs = [
    chatState.onStatus((event) => chatRelay.broadcast(event)),
    hostLink.onEvent(hostFrames.handle),
    hostLink.onHostStatus((hostId, status) => {
      if (status === 'online') openFiles.hostReturned(hostId);
    }),
    fanOutStoreChanges({ ...deps, connections }),
    // A call that begins after Patch Voice asked to follow its chat takes the follow up.
    connections.surfaceCalls.onChange((surfaceId) => {
      for (const conn of connections.connsFor(surfaceId)) surfaceFrames.refollow(conn);
    }),
  ];
  hostPresence.start();

  const hub = new WsHub({
    connections,
    reports,
    calls,
    hostPresence,
    chatRelay,
    hostHello,
    connect,
    forgetRoutesOn: (hostId) => {
      terminals.endOnHost(hostId);
      terminals.forgetSearchesOn(hostId);
    },
    stop: () => {
      hostPresence.stop();
      terminals.dispose();
      for (const unsub of unsubs) unsub();
    },
  });
  return { hub, surfaceFrames, hostFrames, hostPresence, terminals, history, connect };
}

export function createWsHub(deps: WsHubDeps, ports: WsHubPorts): WsHub {
  return assembleWsHub(deps, ports).hub;
}
