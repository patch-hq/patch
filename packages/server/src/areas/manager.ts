import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
import { ManagerFinishedCollector } from '../manager-finished.js';
import { registerManagerFinishedRoutes } from '../manager-finished-routes.js';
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
  managerFinished: ManagerFinishedCollector;
  /** The host the Manager's chat row names; null before a host has announced it. */
  specialThreadHost(): string | null;
}

/** The Manager thread: its finished-chat digests and session rotation. */
export function buildManagerArea(
  app: FastifyInstance,
  core: CoreArea,
  deps: { settings: SharedSettingsService; notifications: NotificationsArea; hub: WsHub },
): ManagerArea {
  const { log, registry, accountDir, now, idGenerator, chatState, hostLink } = core;
  const { settings, notifications, hub } = deps;
  const specialThreadHost = (): string | null =>
    chatState.held(SPECIAL_THREAD_IDS.manager)?.hostId ?? null;

  const managerFinished = new ManagerFinishedCollector({
    chats: chatState,
    settings: () => settings.current(),
    managerHostId: () => {
      const id = specialThreadHost();
      return id && hostLink.onlineHostIds().includes(id) ? id : undefined;
    },
    hostDescribed: (hostId) => hub.hostDescribed(hostId),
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

  return { managerFinished, specialThreadHost };
}
