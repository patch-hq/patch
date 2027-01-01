import type { FastifyInstance } from 'fastify';
import { ItemChats } from '../app-items/chats.js';
import { startOptions } from '../app-items/options.js';
import { registerAppItemRoutes } from '../app-items/routes.js';
import { AppItemStore } from '../app-items/store.js';
import { AppUpdates } from '../app-items/updates.js';
import type { ChatStarter } from '../chat-starter.js';
import type { FolderRegistry } from '../folder-registry.js';
import type { SubscriptionStore } from '../jobs/webhook/subscriptions.js';
import { configuredPublicUrl } from '../public-url.js';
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
  }: {
    store: AppItemStore;
    chatStarter: ChatStarter;
    folders: FolderRegistry;
    subscriptions: SubscriptionStore;
  },
): AppItemsArea {
  const { registry, hostLink, idGenerator, now } = core;
  const { roster, records } = core.store;
  const logger = logOf(core);
  const updates = new AppUpdates({ store, roster, subscriptions, now, logger });
  const unwatch = subscriptions.onMoved((chatId) => updates.chatMoved(chatId));
  registerAppItemRoutes(app, {
    logger,
    registry,
    roster,
    records,
    store,
    subscriptions,
    updates,
    chats: new ItemChats({
      store,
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
  app.addHook('onReady', async () => updates.start());
  app.addHook('onClose', async () => {
    unwatch();
    updates.stop();
  });
  return {
    tieAppItem: ({ app: name, id, title }, chatId) => {
      const item = store.tieFor(name, id, { chatId, title });
      updates.changed(item.appId, item.id);
    },
  };
}
