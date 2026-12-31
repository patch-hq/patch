import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
import type { AppItemStore } from '../app-items/store.js';
import { ManagerFinishedCollector } from '../manager-finished.js';
import { registerManagerFinishedRoutes } from '../manager-finished-routes.js';
import type { SharedSettingsService } from '../shared-settings/index.js';
import { ThreadRotator } from '../thread-rotation.js';
import type { WsHub } from '../ws-hub.js';
import type { CoreArea } from './core.js';
import { ordinaryChats } from '../subagent-frames.js';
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
}

/** The Manager thread: its finished-chat digests and session rotation. */
export function buildManagerArea(
  app: FastifyInstance,
  core: CoreArea,
  deps: {
    settings: SharedSettingsService;
    notifications: NotificationsArea;
    hub: WsHub;
    appItems: Pick<AppItemStore, 'isQuiet'>;
  },
): ManagerArea {
  const { log, registry, accountDir, now, idGenerator, chatState, hostLink } = core;
  const { settings, notifications, hub } = deps;

  const managerFinished = new ManagerFinishedCollector({
    chats: chatState,
    isQuiet: (chatId) => deps.appItems.isQuiet(chatId),
    settings: () => settings.current(),
    hostOnline: (id) => hostLink.onlineHostIds().includes(id),
    hostDescribed: (hostId) => hub.hostDescribed(hostId),
    hostName: (hostId) => registry.hostName(hostId),
    deliver: (id, req) => {
      hostLink.sendTo(id, 'manager-finished', { type: 'manager.finished_run', ...req });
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
    if (event.type === 'manager.finished_result') void managerFinished.onResult(event);
    else ordinaryChats(chatState, (e) => void managerFinished.observe(e))(event);
  });
  const finishedTick = setInterval(() => void managerFinished.tick(), MANAGER_FINISHED_TICK_MS);
  finishedTick.unref();
  registerManagerFinishedRoutes(app, { registry, collector: managerFinished });

  const threadRotator = new ThreadRotator({
    chats: chatState,
    settings: () => settings.current(),
    rotate: (chatId) =>
      hostLink.send('thread-rotation', { type: 'chat.rotate_request', chatId, carry: false }),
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

  return { managerFinished };
}
