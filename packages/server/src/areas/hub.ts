import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { CallCommandEvent, heldMessageExpiredText, type WireEvent } from '@patch/wire';
import { authed } from '../http/authed.js';
import { senderOf } from '../caller/caller.js';
import type { BuildOptions } from '../app.js';
import { attachApiRpcBridge } from '../api-rpc-bridge.js';
import { registerCrossHostBridge } from '../cross-host.js';
import { attachEventsRpcBridge } from '../events-rpc-bridge.js';
import { HostHealthTracker } from '../host-health.js';
import { InboundHostLink } from '../host-link.js';
import { LostChats } from '../lost-chats.js';
import { OrphanLifecycle } from '../orphan-lifecycle.js';
import { QueueTracker } from '../queue-tracker.js';
import { ServerQueue } from '../server-queue.js';
import type { SharedSettingsService } from '../shared-settings/index.js';
import { VERSION } from '../version.js';
import { sendExpoData } from '../notifications/expo.js';
import { ringEndedPush } from '../notifications/ring-ended-push.js';
import type { WsHub } from '../ws-hub.js';
import { createWsHub } from '../ws/index.js';
import type { ActivityArea } from './activity.js';
import type { CoreArea } from './core.js';
import type { DevicesArea } from './devices.js';
import type { DownloadsArea } from './downloads.js';
import type { DraftsArea } from './drafts.js';
import type { NotificationsArea } from './notifications.js';
import type { PermissionsArea } from './permissions.js';
import type { WebArea } from './web.js';

export interface HubArea {
  hub: WsHub;
  hostHealth: HostHealthTracker;
  serverQueue: ServerQueue;
}

/**
 * The server's live view of its hosts and surfaces: why a host is offline, the
 * server-run message queue that decides every chat's status, the WebSocket hub
 * that fans host frames out to surfaces, and the host-side tools that reach the
 * server through the link.
 */
export function buildHubArea(
  app: FastifyInstance,
  opts: BuildOptions,
  core: CoreArea,
  deps: {
    settings: SharedSettingsService;
    drafts: DraftsArea;
    devices: DevicesArea;
    activity: ActivityArea;
    notifications: NotificationsArea;
    downloads: DownloadsArea;
    web: WebArea;
    permissions: PermissionsArea;
  },
): HubArea {
  const { settings, drafts, devices, activity, notifications, downloads, web, permissions } = deps;
  // spec/09 § `patch_call`: a ring that ended stops ringing on phones that rang from a push.
  const ringEnded = ringEndedPush({
    phones: () => {
      const account = core.registry.getAccount();
      return account ? core.registry.listPushTokenRecords(account.accountId) : [];
    },
    sendData: opts.sendPushData ?? ((tokens, data) => sendExpoData(tokens, data)),
    logger: core.log.child({ component: 'calls' }),
  });
  const {
    log,
    registry,
    accountDir,
    now,
    idGenerator,
    presence,
    connections,
    networks,
    chatState,
    hostIngest,
    hostLink,
  } = core;

  // The queue and the tracker answer for chats that are live, which are the rows held.
  const heldChats = { get: (chatId: string) => chatState.held(chatId) };
  const queueTracker = new QueueTracker(heldChats);
  hostLink.onEvent((event) => queueTracker.observe(event));

  // Why a host went offline, worked out from its heartbeat reports, and whether
  // it is too short of memory to be handed more work.
  const hostHealth = new HostHealthTracker({
    now,
    onCriticalChange: (hostId) => serverQueue.hostHealthChanged(hostId),
    // `hub` is built below; a change only arrives once hosts report, long after.
    onStrainChange: (hostId) => hub.republishHost(hostId),
  });
  hostLink.onEvent((event) => hostHealth.observe(event));
  hostLink.onHostStatus((hostId, status) => {
    hostHealth.observe({ type: status === 'online' ? 'host.online' : 'host.offline', hostId });
  });

  // The hub reads the queue and the queue's expiry tells the hub, so each sees
  // the other only from callbacks that run after both exist.
  const serverQueue: ServerQueue = new ServerQueue({
    chats: {
      ...heldChats,
      factsOf: (chatId) => chatState.factsOf(chatId),
      isHostAway: (hostId) => chatState.isHostAway(hostId),
    },
    sendTo: (hostId, surfaceId, event) =>
      hostLink.sendTo(hostId, surfaceId, event, { direct: true }),
    isOnline: (hostId) => hostLink.isOnline(hostId),
    openChats: async (chatIds) => {
      await Promise.all(chatIds.map((id) => chatState.open(id)));
    },
    hostCritical: (hostId) => hostHealth.critical(hostId),
    // Its files are the message's now, so none is left on the draft for the next one.
    accepted: ({ chatId, attachments }) =>
      drafts.composerAttachments.release(
        chatId,
        (attachments ?? []).map((a) => a.id),
      ),
    userWaiting: (chatId) => notifications.chatCompletionNotifier.userWaiting(chatId),
    inject: (event) => hostLink.injectHostEvent(event),
    onOwedChange: (chatId) => void chatState.recompute(chatId),
    // A message nobody picked up in time is said in its chat now, and in the
    // host's own record when it is back: never dropped in silence.
    expired: (chatId, event, heldAt) => {
      void (async () => {
        const hostId = (await chatState.open(chatId))?.hostId;
        if (hostId === undefined) return;
        const hostName = registry.hostLabel(hostId);
        hostLink.sendTo(hostId, '_server', {
          type: 'chat.held_input_expired',
          chatId,
          text: event.message,
          heldAt,
          hostName,
        });
        const text = heldMessageExpiredText(hostName, event.message);
        const state = await chatState.markHeldExpired(chatId, text);
        if (state) hub.broadcastChatState(state);
        await hostLink.injectHostEvent({
          type: 'chat.error',
          chatId,
          error: { code: 'held_message_expired', message: text },
        });
      })().catch((err) =>
        log.error({ err, chatId }, 'a held message expired but its chat could not be told'),
      );
    },
    dataDir: accountDir,
    logger: log.child({ component: 'server-queue' }),
  });
  // A host that attaches is told what the queue holds for it.
  hostLink.onHostStatus((hostId, status) => {
    if (status === 'online') serverQueue.hostAttached(hostId);
  });
  chatState.connect({
    owed: (chatId) => serverQueue.owes(chatId),
    heldFields: (hostId, chatId, applied) => core.hostInbox.heldFields(hostId, chatId, applied),
  });
  chatState.onHostFacts((chatId, hostId) => serverQueue.hostSnapshot(chatId, hostId));
  const lostChats = new LostChats({
    records: core.store.records,
    hostName: (chatId) => registry.hostLabel(chatState.held(chatId)?.hostId ?? ''),
  });
  /** A message refused by a host that no longer has its chat: written in the chat, with its words, before they leave the queue. */
  const keepingWords = async (event: WireEvent, from: string | null): Promise<WireEvent> => {
    if (event.type !== 'chat.error' || event.error.code !== 'chat_not_found') return event;
    const { chatId, rejectedLocalId: localId } = event;
    if (localId === undefined || chatState.held(chatId)?.hostId !== from) return event;
    const text = serverQueue.sentText(chatId, localId);
    return text === undefined ? event : lostChats.entry({ chatId, localId, text });
  };
  // The server alone decides a chat's status: the registry applies each host
  // frame's facts before anything else sees it, so every reader downstream gets
  // the server's status, never a host's.
  hostLink.setEventGate?.(async (event, fromHostId) => {
    const chatId = (event as { chatId?: unknown }).chatId;
    if (typeof chatId === 'string') await chatState.open(chatId);
    if (event.type === 'chat.state' && fromHostId !== null)
      await chatState.factsApplied(fromHostId);
    const gated = chatState.gate(event);
    const out = serverQueue.gate(await keepingWords(gated, fromHostId));
    chatState.markApplied(gated, out);
    return out;
  });
  // Every message for a host goes through the queue, whoever sends it.
  hostLink.setInputRouter?.((surfaceId, event) => serverQueue.enqueue(surfaceId, event));
  const hub = createWsHub(
    {
      hostOfflineReason: (hostId) => hostHealth.offlineReason(hostId),
      hostStrain: (hostId) => hostHealth.strain(hostId),
      onHostSleep: (hostId, asleep) => hostHealth.noteAsleep(hostId, asleep),
      logger: log.child({ component: 'ws-hub' }),
      callsPath: join(accountDir, 'calls.json'),
      onChatLinkLost: (chatId) => notifications.chatCompletionNotifier.hostLinkLost(chatId),
      sharedSettings: () => settings.changedEvent(),
      voiceTrustedDevices: () => settings.current().voiceTrustedDevices,
      timersSnapshot: () => ({ type: 'timers.changed', timers: devices.timers.list() }),
      cardsSnapshot: () => ({ type: 'cards.changed', cards: devices.screens.allCards() }),
      ...(opts.moves ? { serverMove: () => opts.moves?.record() ?? null } : {}),
      registry,
      presence,
      hostLink,
      hostAsks: core.hostAsks,
      chatState,
      activity: activity.log,
      ...(opts.hostAway !== undefined ? { hostAway: opts.hostAway } : {}),
      ...(opts.terminalLossWindowMs !== undefined
        ? { terminalLossWindowMs: opts.terminalLossWindowMs }
        : {}),
      queueTracker,
      serverQueue,
      records: core.store.records,
      roster: core.store.roster,
      ingest: hostIngest,
      composerDrafts: drafts.composerDrafts,
      onChatOpened: (chatId) => notifications.needsYou.opened(chatId),
      viewPosition: drafts.viewPosition,
      listView: drafts.listView,
      readMarks: core.readMarks,
      speechEngines: devices.speechEngines,
      newChatDrafts: drafts.newChatDrafts,
      tasks: drafts.tasks,
      agentReports: drafts.agentReports,
      composerAttachments: drafts.composerAttachments,
      newChatAttachments: drafts.newChatAttachments,
      idGenerator,
      getAppVersion: web.bundleVersion,
      serverVersion: VERSION,
      autoUpdateHosts: () => downloads.updateControl.mayUpdate(),
      publishedHost: downloads.publishedHost,
      // Only an InboundHostLink can accept a live host socket; a stand-in link
      // has none, so host hellos are rejected by the gate.
      ...(hostLink instanceof InboundHostLink
        ? { attachHost: (socket, hostId, o) => hostLink.attach(socket, hostId, o) }
        : {}),
      ...(opts.helloTimeoutMs !== undefined ? { helloTimeoutMs: opts.helloTimeoutMs } : {}),
      ...(opts.surfaceKeepalive !== undefined ? { surfaceKeepalive: opts.surfaceKeepalive } : {}),
      permissions,
      onCallMissed: (record) => void notifications.callOrchestrator.missed(record),
      onCallRingEnded: (record) => void ringEnded(record),
    },
    { connections, networks },
  );
  hub.register(app);
  // A person's archive, delete, pin, snooze or hide is the server's to show at once; the host's report of it waits
  // for the host to have applied it. Archiving or deleting drops what the server holds for the chat.
  const orphans = new OrphanLifecycle({
    chatState,
    broadcast: (state) => hub.broadcastChatState(state),
    logger: log,
    now,
  });
  hostLink.onEvent((event, from) => {
    void orphans.heard(event, from);
    if (event.type === 'chat.error' && event.error.code === 'chat_not_found' && from !== null) {
      chatState.hostLacks(event.chatId, from);
    }
  });
  core.hostInbox.onPersonChange((hostId, event) => {
    orphans.requested(hostId, event);
    const { chatId } = event as { chatId: string };
    if (
      (event.type === 'chat.archive_request' && event.archived) ||
      (event.type === 'chat.delete_request' && event.deleted)
    )
      serverQueue.clear(chatId);
    chatState
      .changeByPerson(chatId, event)
      .then((state) => state && hub.broadcastChatState(state))
      .catch((err: unknown) =>
        log.error({ err, chatId, type: event.type }, 'person change not applied'),
      );
  });
  // spec/15 § Incoming call: a phone declines a ring from a background task, with no socket
  // open, so a call command can also come over REST. The surface is the caller's credential.
  app.post(
    '/api/calls/command',
    authed(registry, async (req, reply, auth) => {
      const raw = (req.body ?? {}) as Record<string, unknown>;
      const parsed = CallCommandEvent.safeParse({
        ...raw,
        type: 'call.command',
        surfaceId: undefined,
        surfaceKind: undefined,
      });
      if (!parsed.success) {
        return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'bad command' });
      }
      const surfaceKind = auth.kind === 'allowed-agent' ? 'agent' : auth.surfaceKind;
      const ack = await hub.commandCall({ surfaceId: senderOf(auth), surfaceKind }, parsed.data);
      // Nothing was handed on: say so, so the caller keeps the command rather than reading it as taken.
      if (ack === 'later') return reply.code(503).send({ error: 'host_offline' });
      return 'refused' in ack ? reply.code(409).send({ error: ack.refused }) : ack;
    }),
  );
  // Restoring can expire what waited too long, and that is told to the surfaces through the hub.
  app.addHook('onReady', () => serverQueue.restore());
  // Catches a host build being published after this server started.
  const hostRecheck = setInterval(() => hub.recheckHostVersions(), 30_000);
  hostRecheck.unref();
  app.addHook('onClose', async () => {
    clearInterval(hostRecheck);
    hub.shutdown(opts.restartTarget?.() ?? null);
  });

  // An agent's cross-chat tools reach the server through the host link: spawn
  // on the host it names, and answer from the account-wide chat mirror and
  // every host's chat logs (only the server sees every host's chats).
  registerCrossHostBridge({
    logger: log.child({ component: 'cross-host' }),
    timers: devices.timers,
    screens: devices.screens,
    tv: devices.tv,
    experimentalScreens: () => settings.current().experimentalScreens,
    permissions: permissions.permissions,
    lostChats,
    refuseAway: core.refuseAway,
    hostLink,
    chatState,
    registry,
    activity: activity.reader,
    records: core.store.records,
    store: core.store,
  });

  // A host's own CLI manages patch through the link, with no paired credential,
  // and tails the account's events the same way (`patch logs`).
  const detachApiBridge = attachApiRpcBridge({
    link: hostLink,
    app,
    registry,
    internalCallers: core.internalCallers,
    logger: log.child({ component: 'api-rpc-bridge' }),
  });
  const detachEventsBridge = attachEventsRpcBridge({
    link: hostLink,
    onBroadcast: (tap) => connections.onBroadcast(tap),
    logger: log.child({ component: 'events-rpc-bridge' }),
  });
  app.addHook('onClose', async () => {
    detachApiBridge();
    detachEventsBridge();
  });

  return { hub, hostHealth, serverQueue };
}
