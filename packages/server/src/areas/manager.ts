import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { DEFAULT_SHARED_SETTINGS, SPECIAL_THREAD_IDS } from '@patch/wire';
import { authed } from '../http/authed.js';
import { ManagerFinishedCollector } from '../manager-finished.js';
import { registerManagerFinishedRoutes } from '../manager-finished-routes.js';
import { ManagerHome, ManagerHomeError } from '../manager-home.js';
import type { SharedSettingsService } from '../shared-settings/index.js';
import { ThreadRotator } from '../thread-rotation.js';
import type { WsHub } from '../ws-hub.js';
import type { CoreArea } from './core.js';
import type { NotificationsArea } from './notifications.js';

/**
 * How often finished chats are checked for a due delivery. Well under the
 * shortest batch interval: the interval decides, this is the clock resolution.
 */
const MANAGER_FINISHED_TICK_MS = 10_000;
/** Session rotation compares HH:MM, so a much less frequent tick than the watch loop's is enough. */
const THREAD_ROTATION_TICK_MS = 30_000;

export interface ManagerArea {
  managerHome: ManagerHome;
  managerFinished: ManagerFinishedCollector;
  /** The host the Manager and the other special threads run on; null when none is chosen. */
  specialThreadHost(): string | null;
}

/** The Manager thread: which host it lives on (the user's choice, changed only by them), its finished-chat digests, and session rotation. */
export function buildManagerArea(
  app: FastifyInstance,
  core: CoreArea,
  deps: { settings: SharedSettingsService; notifications: NotificationsArea; hub: WsHub },
): ManagerArea {
  const { log, registry, accountDir, now, idGenerator, chatState, store, hostLink } = core;
  const { settings, notifications, hub } = deps;
  const specialThreadHost = (): string | null => registry.managerHostId();

  const managerHome = new ManagerHome({
    registry,
    records: store.records,
    contextWindow: () => DEFAULT_SHARED_SETTINGS.managerContextWindow,
    sendTo: (hostId, surfaceId, event) => hostLink.sendTo(hostId, surfaceId, event),
    registeredHostIds: () => registry.registeredHostIds(),
    onChanged: () => hub.republishAllHosts(),
    rehomeThread: async (chatId, hostId) => {
      const row = await chatState.open(chatId);
      if (!row) return;
      const state = await chatState.rehome(chatId, hostId, row.folder);
      if (state) hub.broadcastChatState(state);
    },
    currentFolder: () => settings.current().managerFolder,
    resetFolder: () => settings.update({ managerFolder: '' }),
  });
  // The server decides which host runs the Manager; each host is told as it attaches.
  hostLink.onHostStatus((hostId, status) => {
    if (status !== 'online') return;
    const manager = registry.managerHostId();
    if (manager !== null) {
      hostLink.sendTo(hostId, '_server', { type: 'host.set_manager', hostId: manager });
    }
    // A change of home made while this host was away is told again; it acts on each once.
    const handover = managerHome.pendingFor(hostId);
    if (handover) hostLink.sendTo(hostId, '_server', handover);
  });

  app.get(
    '/api/manager/home',
    authed(registry, async () => ({ hostId: managerHome.current() })),
  );
  // The summary shown to the user, to edit or clear, before they change home.
  app.get(
    '/api/manager/home/draft',
    authed(registry, async (req, reply) => {
      const hostId = (req.query as { hostId?: unknown } | null)?.hostId;
      if (typeof hostId !== 'string' || hostId === '') {
        return reply.code(400).send({ error: 'hostId is required' });
      }
      try {
        return { message: await managerHome.draft(hostId) };
      } catch (e) {
        if (e instanceof ManagerHomeError)
          return reply.code(409).send({ error: e.code, message: e.message });
        throw e;
      }
    }),
  );
  app.put(
    '/api/manager/home',
    authed(registry, async (req, reply) => {
      const body = req.body as { hostId?: unknown; message?: unknown } | null;
      if (typeof body?.hostId !== 'string' || body.hostId === '') {
        return reply.code(400).send({ error: 'hostId is required' });
      }
      if (typeof body.message !== 'string') {
        return reply.code(400).send({ error: 'message is required (empty to send none)' });
      }
      try {
        await managerHome.change(body.hostId, body.message);
      } catch (e) {
        if (e instanceof ManagerHomeError)
          return reply.code(409).send({ error: e.code, message: e.message });
        throw e;
      }
      log.info({ hostId: body.hostId }, 'manager home changed');
      return { hostId: body.hostId };
    }),
  );

  const managerFinished = new ManagerFinishedCollector({
    chats: chatState,
    settings: () => settings.current(),
    managerHostId: () => {
      const id = specialThreadHost();
      return id && hostLink.onlineHostIds().includes(id) ? id : undefined;
    },
    hostTakesFinished: (hostId) => hub.hostManagerFinished(hostId),
    hostName: (hostId) => registry.hostName(hostId),
    deliver: (req) => {
      const id = specialThreadHost();
      if (!id) throw new Error('the Manager has no home host');
      hostLink.sendTo(id, 'manager-finished', { type: 'manager.finished_run', ...req });
    },
    tellManager: ({ message, localId }) => {
      const id = specialThreadHost();
      if (!id) throw new Error('the Manager has no home host');
      hostLink.sendTo(id, 'manager-moved-on', {
        type: 'chat.input',
        chatId: SPECIAL_THREAD_IDS.manager,
        message,
        localId,
        origin: 'machine',
      });
    },
    reportFailure: (message) => {
      void notifications.router
        .route({
          type: 'notify',
          chatId: SPECIAL_THREAD_IDS.manager,
          message,
          priority: 'normal',
          needsYou: true,
        })
        .catch((err: unknown) => {
          log.error({ err }, 'manager-finished: could not tell the user a delivery failed');
        });
    },
    path: join(accountDir, 'manager-finished.json'),
    logger: log.child({ component: 'manager-finished' }),
    idGenerator,
    now,
  });
  hostLink.onEvent((event) => {
    void managerFinished.observe(event);
    if (event.type === 'manager.finished_result') void managerFinished.onResult(event);
  });
  const finishedTick = setInterval(() => void managerFinished.tick(), MANAGER_FINISHED_TICK_MS);
  finishedTick.unref();
  registerManagerFinishedRoutes(app, { registry, collector: managerFinished });

  const threadRotator = new ThreadRotator({
    chats: chatState,
    settings: () => settings.current(),
    rotate: (chatId) => hostLink.send('thread-rotation', { type: 'chat.rotate_request', chatId }),
    logger: log.child({ component: 'thread-rotation' }),
  });
  const rotationTick = setInterval(
    () =>
      void threadRotator
        .tick()
        .catch((err: Error) => log.error({ err: err.message }, 'thread rotation: tick failed')),
    THREAD_ROTATION_TICK_MS,
  );
  rotationTick.unref();
  app.addHook('onClose', async () => {
    clearInterval(finishedTick);
    clearInterval(rotationTick);
  });

  return { managerHome, managerFinished, specialThreadHost };
}
