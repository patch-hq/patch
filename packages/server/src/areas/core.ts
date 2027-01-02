import { makeRefuseAway, type RefuseAway } from '../host-away-refusal.js';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import { ulid } from 'ulid';
import type { BuildOptions } from '../app.js';
import { prepareAccountData } from '../account-data.js';
import { attachRecordImport } from '../chat-record-import.js';
import { LiveChatState } from '../live-chat-state.js';
import { registerHealthz } from '../healthz.js';
import { HostIngest } from '../host-ingest.js';
import { HostInbox } from '../host-inbox.js';
import { type HostLink, InboundHostLink } from '../host-link.js';
import { createHostAsks, type HostAsks } from '../host-asks.js';
import { ModelCatalogues } from '../model-catalogues.js';
import { ExpoPushBackend } from '../notifications/expo.js';
import { NotificationLog } from '../notifications/log.js';
import type { PushBackend } from '../notifications/router.js';
import { PresenceTracker } from '../presence.js';
import { ReadMarkStore } from '../read-marks.js';
import { Registry } from '../registry.js';
import type { MintVoice } from '../voice/token.js';
import { isDeviceSurfaceKind, mintVoiceToken } from '@patch/auth';
import { DeviceNetworks } from '../device-networks.js';
import { lookupIp } from '../ip-geo.js';
import { registerCallerAuthority } from '../caller/authority.js';
import type { InternalCallers } from '../caller/caller.js';
import { registerChatIdCheck } from '../chat-id.js';
import { localAdminToken } from '../local-admin.js';
import type { SealedStore } from '../sealed-store.js';
import { openServerSecrets } from '../server-secrets.js';
import { openStore, type Store } from '../store.js';
import { OldChatLogs } from '../upgrades/old-chat-logs.js';
import { SurfaceConnections } from './connections.js';

const PRESENCE_SWEEP_INTERVAL_MS = 5_000;

export interface CoreArea {
  log: Logger;
  registry: Registry;
  /** Vouches for a request the server runs in-process on a host's behalf. */
  internalCallers: InternalCallers;
  /** The server's own files: the data folder itself. */
  serverDir: string;
  /** The server's own secrets. */
  secrets: SealedStore;
  /** Everything that belongs to the account lives in its folder inside the data folder. */
  accountDir: string;
  now: () => number;
  idGenerator: () => string;
  /** Guards the dev-only diagnostic routes; never sent to a host or surface. Unset when absent or too short to be one. */
  secret: string | undefined;
  /** Mints a voice token with the account key, for the token route and for device sessions. */
  mintVoice: MintVoice;
  presence: PresenceTracker;
  connections: SurfaceConnections;
  /** Where the account's connected devices are, for judging a sign-in request. */
  networks: DeviceNetworks;
  push: PushBackend;
  /** What agents sent, with read state (the bell). The host link reports what it set aside here. */
  notificationLog: NotificationLog;
  /** What is live in each chat, and the one thing that changes a chat's row. */
  chatState: LiveChatState;
  /** The refusal for a request that needs a host that is away; the one wording of it. */
  refuseAway: RefuseAway;
  /** The account's read mark per chat; one source of unread for every surface. */
  readMarks: ReadMarkStore;
  /** The account's database: the record, the roster and search. */
  store: Store;
  hostIngest: HostIngest;
  hostInbox: HostInbox;
  hostLink: HostLink;
  /** The one way to ask a host something and wait for its answer. */
  hostAsks: HostAsks;
  /** What each host offers as models, kept for a host that is away. */
  modelCatalogues: ModelCatalogues;
}

/** What every other area stands on: identity, the account's data folder, the surfaces and the host link. */
export async function buildCoreArea(app: FastifyInstance, opts: BuildOptions): Promise<CoreArea> {
  const log = app.log as unknown as Logger;
  const serverDir = opts.dataDir ?? opts.registry?.dataDir;
  if (!serverDir) throw new Error('build(): either registry or dataDir is required');
  const secrets = opts.secrets ?? openServerSecrets(serverDir);
  const registry = opts.registry ?? Registry.load(serverDir, secrets);

  // Before any route is registered: it admits or refuses every request, and checks each route is in its table.
  const localAdmin = opts.dataDir ? () => localAdminToken(secrets) : undefined;
  localAdmin?.(); // made as the server starts: the commands on this machine only read it
  const internalCallers = registerCallerAuthority(app, registry, localAdmin);
  registerChatIdCheck(app);
  registerHealthz(app);

  // A data folder still in the old flat layout is moved over before anything opens a file.
  const accountDir = opts.dataDir
    ? prepareAccountData(
        opts.dataDir,
        log.child({ component: 'account-data' }),
        opts.keepInDataDir ?? [],
      )
    : registry.dataDir;
  const now = opts.nowMs ?? ((): number => Date.now());
  const idGenerator = opts.idGenerator ?? ((): string => ulid());
  const secret =
    opts.internalToken && opts.internalToken.length >= 16 ? opts.internalToken : undefined;

  const mintVoice: MintVoice = async (args) => {
    const privateKey = registry.getAccountPrivateKey();
    if (!privateKey) throw new Error('no account to sign a voice token with');
    const surface = registry.getSurface(args.surfaceId);
    if (!surface) throw new Error(`no surface ${args.surfaceId} to sign a voice token for`);
    const shared = isDeviceSurfaceKind(surface.surfaceKind) ? { shared: true as const } : {};
    return mintVoiceToken({ ...args, ...shared, privateKey });
  };
  const readers = Number(process.env['PATCH_DB_READERS']);
  const store = await openStore({
    accountDir,
    logger: log,
    now,
    ...(readers > 0 ? { readers } : {}),
  });
  const oldChatLogs = new OldChatLogs(store, accountDir, log.child({ component: 'old-chats' }));
  app.addHook('onListen', async () => oldChatLogs.start());
  app.addHook('onClose', async () => {
    await oldChatLogs.stop();
    await store.close();
  });

  const presence = new PresenceTracker();
  // Nothing else ages a silent surface to `stale`, so /api/presence would call it online forever.
  const presenceSweep = setInterval(() => presence.sweep(now()), PRESENCE_SWEEP_INTERVAL_MS);
  presenceSweep.unref();
  app.addHook('onClose', async () => clearInterval(presenceSweep));

  const connections = new SurfaceConnections({
    logger: log.child({ component: 'ws-hub' }),
    presence,
  });
  const networks = new DeviceNetworks(opts.locateIp ?? lookupIp);
  const push = opts.pushBackend ?? new ExpoPushBackend();
  const notificationLog = new NotificationLog({
    dataDir: accountDir,
    logger: log.child({ component: 'notification-log' }),
    nowMs: now,
    onChange: (snap) =>
      void connections.sendToAll({ type: 'notifications.changed', unread: snap.unread }),
  });

  const chatState = new LiveChatState({
    roster: store.roster,
    logger: log.child({ component: 'chat-state' }),
    now,
  });
  app.addHook('onClose', async () => {
    chatState.stop();
    await chatState.settled();
  });
  const readMarks = new ReadMarkStore({
    dataDir: accountDir,
    logger: log.child({ component: 'read-marks' }),
    onUnreadable: (message) => notificationLog.add({ message, importance: 'normal' }),
  });
  chatState.connect({}, readMarks);
  // What an agent sent is new activity in its chat, so the chat is unread again.
  notificationLog.onAdd((entry) => {
    if (entry.chatId) {
      void chatState.open(entry.chatId).then((chat) => chat && readMarks.markUnread([chat]));
    }
  });
  // Built before the link: its ingest decides, per host frame, what the record keeps.
  const hostIngest = new HostIngest({
    records: store.records,
    chatState,
    logger: log.child({ component: 'host-ingest' }),
    dataDir: accountDir,
  });
  const hostInbox = new HostInbox({
    dataDir: accountDir,
    logger: log.child({ component: 'host-inbox' }),
  });
  const hostLink: HostLink =
    opts.hostLink ??
    new InboundHostLink({
      logger: log.child({ component: 'host-link' }),
      inbox: hostInbox,
      ingest: hostIngest,
      resolveChatHost: (chatId: string) => chatState.held(chatId)?.hostId ?? null,
      onRefused: ({ chatId, message }) =>
        notificationLog.add({
          message,
          importance: 'normal',
          ...(chatId !== undefined ? { chatId } : {}),
        }),
      chatName: (chatId: string) => chatState.held(chatId)?.name ?? undefined,
      registeredHostIds: () => registry.registeredHostIds(),
      hostName: (hostId: string) => registry.hostName(hostId),
    });
  app.addHook('onClose', async () => hostLink.close());
  const refuseAway = makeRefuseAway(registry, chatState);
  const hostAsks = createHostAsks({
    hostLink,
    idGenerator,
    logger: log.child({ component: 'host-asks' }),
    refuseAway,
  });
  const modelCatalogues = new ModelCatalogues({
    dir: join(accountDir, 'model-catalogues'),
    hostLink,
    hostAsks,
    logger: log.child({ component: 'model-catalogues' }),
    now,
  });

  // First, so every later observer reads the state this event just wrote.
  hostLink.onEvent(async (event) => void (await chatState.observe(event)));
  attachRecordImport(hostLink, store.records, chatState, log);

  return {
    log,
    registry,
    internalCallers,
    serverDir,
    secrets,
    accountDir,
    now,
    idGenerator,
    secret,
    mintVoice,
    presence,
    connections,
    networks,
    push,
    notificationLog,
    chatState,
    refuseAway,
    readMarks,
    store,
    hostIngest,
    hostInbox,
    hostLink,
    hostAsks,
    modelCatalogues,
  };
}
