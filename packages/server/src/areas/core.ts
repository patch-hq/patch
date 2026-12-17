import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import { ulid } from 'ulid';
import type { BuildOptions } from '../app.js';
import { prepareAccountData } from '../account-data.js';
import { ChatLogStore } from '../chat-log-store.js';
import { attachRecordImport } from '../chat-record-import.js';
import { backfillMessageCounts } from '../message-count-backfill.js';
import { ChatRegistry } from '../chat-registry.js';
import { HostIngest } from '../host-ingest.js';
import { HostInbox } from '../host-inbox.js';
import { type HostLink, InboundHostLink } from '../host-link.js';
import { JobChatLinks } from '../jobs/chat-links.js';
import { ExpoPushBackend } from '../notifications/expo.js';
import { NotificationLog } from '../notifications/log.js';
import type { PushBackend } from '../notifications/router.js';
import { PresenceTracker } from '../presence.js';
import { ReadMarkStore } from '../read-marks.js';
import { Registry } from '../registry.js';
import type { MintVoice } from '../voice/token.js';
import { mintVoiceToken } from '@patch/auth';
import { DeviceNetworks } from '../device-networks.js';
import { lookupIp } from '../ip-geo.js';
import { registerVoiceAppGuard } from '../http/voice-app-guard.js';
import { SurfaceConnections } from './connections.js';

const PRESENCE_SWEEP_INTERVAL_MS = 5_000;

export interface CoreArea {
  log: Logger;
  registry: Registry;
  /** The server's own files: the data folder itself. */
  serverDir: string;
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
  jobChatLinks: JobChatLinks;
  chatRegistry: ChatRegistry;
  /** The account's read mark per chat; one source of unread for every surface. */
  readMarks: ReadMarkStore;
  chatLogStore: ChatLogStore;
  hostIngest: HostIngest;
  hostInbox: HostInbox;
  hostLink: HostLink;
}

/** What every other area stands on: identity, the account's data folder, the surfaces and the host link. */
export function buildCoreArea(app: FastifyInstance, opts: BuildOptions): CoreArea {
  const log = app.log as unknown as Logger;
  const registry = opts.registry ?? (opts.dataDir ? Registry.load(opts.dataDir) : null);
  if (!registry) throw new Error('build(): either registry or dataDir is required');

  // First hook of the server, so it runs ahead of every route's own auth.
  registerVoiceAppGuard(app, registry);

  const serverDir = opts.dataDir ?? registry.dataDir;
  // A data folder still in the old flat layout is moved over before anything opens a file.
  const accountDir = opts.dataDir
    ? prepareAccountData(opts.dataDir, log.child({ component: 'account-data' }))
    : registry.dataDir;
  if (!accountDir)
    throw new Error('build(): dataDir required for jobs and every other file of the account');
  const now = opts.nowMs ?? ((): number => Date.now());
  const idGenerator = opts.idGenerator ?? ((): string => ulid());
  const secret =
    opts.internalToken && opts.internalToken.length >= 16 ? opts.internalToken : undefined;

  const mintVoice: MintVoice = async (args) => {
    const privateKey = registry.getAccountPrivateKey();
    if (!privateKey) throw new Error('no account to sign a voice token with');
    return mintVoiceToken({ ...args, privateKey });
  };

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

  const jobChatLinks = new JobChatLinks({
    dataDir: accountDir,
    logger: log.child({ component: 'job-chat-links' }),
  });
  // The server owns what it last knew about each chat, so a restart begins from that.
  const chatRegistry = new ChatRegistry({
    logger: log.child({ component: 'chat-registry' }),
    jobChatLinks,
    persistPath: join(accountDir, 'chat-index.jsonl'),
    legacyPath: join(accountDir, 'chat-registry.json'),
  });
  app.addHook('onClose', async () => chatRegistry.flush());
  const readMarks = new ReadMarkStore({
    dataDir: accountDir,
    logger: log.child({ component: 'read-marks' }),
    source: {
      chatIds: () => chatRegistry.ids(),
      lastMessageSeq: (chatId) => chatRegistry.get(chatId)?.lastMessageSeq,
    },
  });
  chatRegistry.setReadMarks(readMarks);
  // What an agent sent is new activity in its chat, so the chat is unread again.
  notificationLog.onAdd((entry) => {
    if (entry.chatId) readMarks.markUnread([entry.chatId]);
  });
  const chatLogStore = new ChatLogStore({
    dataDir: accountDir,
    logger: log.child({ component: 'chat-log-store' }),
  });
  // Built before the link: its ingest decides, per host frame, what the record keeps.
  const hostIngest = new HostIngest({
    chatLogStore,
    chatRegistry,
    logger: log.child({ component: 'host-ingest' }),
    dataDir: accountDir,
    managerHostId: () => registry.managerHostId(),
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
      resolveChatHost: (chatId: string) => chatRegistry.get(chatId)?.hostId ?? null,
      onRefused: ({ chatId, message }) =>
        notificationLog.add({
          message,
          importance: 'normal',
          ...(chatId !== undefined ? { chatId } : {}),
        }),
      managerHostId: () => registry.managerHostId(),
      registeredHostIds: () => registry.registeredHostIds(),
      hostName: (hostId: string) => registry.hostName(hostId),
    });
  app.addHook('onClose', async () => hostLink.close());

  // First, so every later observer reads the state this event just wrote.
  hostLink.onEvent((event) => chatRegistry.observe(event));
  attachRecordImport(hostLink, chatLogStore, chatRegistry, log);
  app.addHook('onClose', async () => chatLogStore.search.close());
  void chatLogStore.search
    .catchUp(
      chatRegistry
        .list({ section: ['all', 'deleted'] })
        .sort((a, b) => b.lastUpdated - a.lastUpdated)
        .map((c) => c.chatId),
    )
    .catch((err) => log.error({ err }, 'search index: catch-up failed'));
  void backfillMessageCounts(chatRegistry, chatLogStore, log).catch((err) =>
    log.error({ err }, 'message count: backfill failed'),
  );

  return {
    log,
    registry,
    serverDir,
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
    jobChatLinks,
    chatRegistry,
    readMarks,
    chatLogStore,
    hostIngest,
    hostInbox,
    hostLink,
  };
}
