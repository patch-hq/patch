import type { FastifyInstance } from 'fastify';
import { ItemChats } from '../app-items/chats.js';
import { startOptions } from '../app-items/options.js';
import { registerAppItemRoutes } from '../app-items/routes.js';
import { AppItemStore } from '../app-items/store.js';
import { AppTasks } from '../app-items/tasks.js';
import { AppUpdates } from '../app-items/updates.js';
import type { PushNoticesDeps } from '../a2a/push.js';
import { registerA2aRoutes } from '../a2a/routes.js';
import type { ChatStarter } from '../chat-starter.js';
import type { FolderRegistry } from '../folder-registry.js';
import type { SubscriptionStore } from '../jobs/webhook/subscriptions.js';
import { configuredPublicUrl } from '../public-url.js';
import { defaultKeysDir, obtainKey, platformKeyStore } from '../secrets-key/index.js';
import { VERSION } from '../version.js';
import type { CoreArea } from './core.js';

const logOf = (core: CoreArea) => core.log.child({ component: 'app-items' });

/** Opened ahead of its area: notifications ask it which chats an app started. */
export const openAppItems = (core: CoreArea): AppItemStore =>
  new AppItemStore({ dir: core.accountDir, now: core.now, logger: logOf(core) });

export interface AppItemsArea {
  /** Ties a connected app's item to a chat for a job (spec/08 § Action). */
  tieAppItem: (item: { app: string; id: string; title: string }, chatId: string) => void;
}

/** Connected apps (spec/01 § App items): their items, the chats started for them, and telling each app what changed. */
export function buildAppItemsArea(
  app: FastifyInstance,
  core: CoreArea,
  {
    store,
    chatStarter,
    folders,
    subscriptions,
    pushFetch,
  }: {
    store: AppItemStore;
    chatStarter: ChatStarter;
    folders: FolderRegistry;
    subscriptions: SubscriptionStore;
    pushFetch: PushNoticesDeps['fetch'];
  },
): AppItemsArea {
  const { registry, hostLink, idGenerator, now, accountDir, serverDir: dataDir } = core;
  const keyStore = platformKeyStore({ accountDir, dataDir, keysDir: defaultKeysDir() });
  const { db, roster, records } = core.store;
  const logger = logOf(core);
  const tasks = new AppTasks({
    db,
    store,
    roster,
    records,
    subscriptions,
    idGenerator,
    now,
    logger,
  });
  const updates = new AppUpdates({ store, roster, subscriptions, tasks, now, logger });
  const unwatch = subscriptions.onMoved((chatId) => updates.chatMoved(chatId));
  const unsubscribe = records.onCommit((chatIds) => {
    for (const chatId of chatIds) void updates.chatWritten(chatId);
  });
  registerAppItemRoutes(app, {
    logger,
    registry,
    roster,
    records,
    store,
    subscriptions,
    updates,
    tasks,
    chats: new ItemChats({
      store,
      tasks,
      registry,
      roster,
      hostLink,
      chatState: core.chatState,
      chatStarter,
      idGenerator,
    }),
    options: () =>
      startOptions({ registry, hostLink, folders, modelCatalogues: core.modelCatalogues }),
    publicUrl: configuredPublicUrl,
    now,
  });
  registerA2aRoutes(app, {
    store,
    tasks,
    push: {
      db,
      key: () => obtainKey(keyStore, accountDir),
      idGenerator,
      ...(pushFetch ? { fetch: pushFetch } : {}),
    },
    publicUrl: configuredPublicUrl,
    version: VERSION,
    logger,
  });
  app.addHook('onReady', async () => updates.start());
  app.addHook('onClose', async () => {
    unwatch();
    unsubscribe();
    updates.stop();
    await tasks.stop();
  });
  return {
    tieAppItem: ({ app: name, id, title }, chatId) => {
      const item = store.tieFor(name, id, { chatId, title });
      updates.changed(item.appId, item.id);
    },
  };
}
