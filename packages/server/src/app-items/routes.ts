// App items over HTTP (spec/01 § App items). Three callers: the app, which
// proves itself with its own key and reaches only its own items; the agent's
// `patch_post`, relayed by the host, which names the chat; and the person, who
// connects and removes apps in Settings.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import { z } from 'zod';
import {
  AppItemAnswers,
  AppItemMessage,
  AppItemStart,
  AppItemTie,
  AppPostBody,
  ConnectedAppChange,
  ConnectedAppCreate,
  type AppItemView,
  type AppOptions,
  type ChatSummary,
  type ConnectedApp,
} from '@patch/wire';
import { trackOf } from '../agent-reads.js';
import type { RecordStore } from '../record-store.js';
import type { Registry } from '../registry.js';
import type { ChatSubscriptions } from '../pending-work.js';
import type { Roster } from '../roster.js';
import { authed, called } from '../http/authed.js';
import { mayStart, type ItemChats } from './chats.js';
import { AppItemError, type AppItemStore, type StoredApp, type StoredItem } from './store.js';
import { endedOf, isAway, stateOf } from './state.js';
import { appOfRequest, chatUrl, shownMessage } from './shown.js';
import type { AppTasks } from './tasks.js';
import type { AppUpdates } from './updates.js';

const ITEM_ID_MAX = 200;
const AgentPost = z.object({ chatId: z.string().min(1) }).passthrough();

export interface AppItemRoutesDeps {
  logger: Logger;
  registry: Registry;
  roster: Pick<Roster, 'get'>;
  records: Pick<RecordStore, 'lastReply'>;
  store: AppItemStore;
  subscriptions: ChatSubscriptions;
  updates: AppUpdates;
  tasks: Pick<AppTasks, 'refresh' | 'forget' | 'endWatches'>;
  chats: ItemChats;
  options: () => Promise<AppOptions>;
  publicUrl: () => string;
  now: () => number;
}

function itemId(id: string): string {
  if (id.length <= ITEM_ID_MAX) return id;
  throw new AppItemError(400, `an item's id is at most ${ITEM_ID_MAX} characters`);
}

export function registerAppItemRoutes(app: FastifyInstance, deps: AppItemRoutesDeps): void {
  const { store, updates, tasks, chats, logger } = deps;

  const parse = <T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, value: unknown): T => {
    const parsed = schema.safeParse(value);
    if (parsed.success) return parsed.data;
    const issue = parsed.error.issues[0]!;
    throw new AppItemError(400, `${issue.path.join('.') || 'body'}: ${issue.message}`);
  };

  const answer = async (reply: FastifyReply, run: () => unknown): Promise<unknown> => {
    try {
      return await run();
    } catch (err) {
      if (err instanceof AppItemError) return reply.code(err.status).send({ error: err.message });
      // The Error itself, so the issue filer reports its message and stack, not just "app items".
      logger.error({ err }, 'app items');
      return reply.code(500).send({ error: (err as Error).message });
    }
  };

  const lastMessageOf = async (
    row: ChatSummary | undefined,
  ): Promise<AppItemView['lastMessage']> => {
    if (!row || row.status === 'deleted') return null;
    const said = await deps.records.lastReply(row.chatId, trackOf(row).track);
    if (!said) return null;
    return { text: shownMessage(said.content), at: said.createdAt ?? null };
  };

  const view = async (item: StoredItem): Promise<AppItemView> => {
    const row = await deps.roster.get(item.chatId);
    const state = stateOf(item, row, {
      now: deps.now(),
      subscriptions: deps.subscriptions.ofChat(item.chatId),
    });
    // What the app is told is what stands while the computer is away.
    if (row && !isAway(row)) store.seen(item, state);
    return {
      id: item.id,
      chatId: item.chatId,
      title: item.title,
      ...(item.url !== undefined ? { url: item.url } : {}),
      state,
      ended: state === 'done' ? endedOf(item, row) : null,
      lastActiveAt: row?.lastActivityAt ?? null,
      lastMessage: await lastMessageOf(row),
      chatUrl: chatUrl(deps.publicUrl(), item.chatId),
      posts: item.posts,
    };
  };

  // The app, with its key

  type AppHandler = (
    from: StoredApp,
    req: FastifyRequest<{ Params: { id: string } }>,
    reply: FastifyReply,
  ) => unknown;
  const byKey =
    (handler: AppHandler) =>
    (req: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply): Promise<unknown> =>
      answer(reply, () => {
        const from = appOfRequest(store, req);
        if (!from) throw new AppItemError(401, 'not the key of a connected app');
        return handler(from, req, reply);
      });

  app.get(
    '/api/app/options',
    byKey((from) => {
      mayStart(from);
      return deps.options();
    }),
  );

  app.get(
    '/api/app/items',
    byKey(async (from) => ({ items: await Promise.all(store.items(from.id).map(view)) })),
  );

  app.get(
    '/api/app/items/:id',
    byKey((from, req) => view(store.item(from.id, req.params.id))),
  );

  app.put(
    '/api/app/items/:id',
    byKey(async (from, req) => {
      const id = itemId(req.params.id);
      const body = parse(AppItemTie, req.body);
      const row = await deps.roster.get(body.chatId);
      if (!row || row.status === 'deleted') throw new AppItemError(404, `no chat ${body.chatId}`);
      const item = store.tie(from.id, id, body);
      await tasks.refresh(from.id, id);
      return view(item);
    }),
  );

  app.delete(
    '/api/app/items/:id',
    byKey(async (from, req) => {
      const { id } = store.item(from.id, req.params.id);
      await tasks.forget(from.id, id, () => store.untie(from.id, id));
      return { ok: true };
    }),
  );

  app.post(
    '/api/app/items/:id/start',
    byKey(async (from, req) => {
      const id = itemId(req.params.id);
      await chats.start(from, id, parse(AppItemStart, req.body));
      updates.changed(from.id, id);
      return view(store.item(from.id, id));
    }),
  );

  app.post(
    '/api/app/items/:id/stop',
    byKey(async (from, req) => {
      await chats.stop(from, req.params.id);
      return view(store.item(from.id, req.params.id));
    }),
  );

  app.post(
    '/api/app/items/:id/answers',
    byKey(async (from, req) => {
      const { id } = req.params;
      await chats.answer(from, id, parse(AppItemAnswers, req.body));
      updates.changed(from.id, id);
      return view(store.item(from.id, id));
    }),
  );

  app.post(
    '/api/app/items/:id/messages',
    byKey(async (from, req) => {
      const id = await chats.send(from, req.params.id, parse(AppItemMessage, req.body));
      updates.changed(from.id, req.params.id);
      return { ok: true, id };
    }),
  );

  // The agent

  app.post(
    '/api/app-items/post',
    called<{ Body: unknown }>((req, reply) =>
      answer(reply, () => {
        const { chatId, ...body } = parse(AgentPost, req.body);
        const { item, post } = store.post(chatId, parse(AppPostBody, body));
        updates.changed(item.appId, item.id);
        return { id: post.id };
      }),
    ),
  );

  // The person

  const shown = (a: StoredApp): ConnectedApp => {
    const updateError = updates.errorOf(a.id);
    return {
      id: a.id,
      name: a.name,
      ...(a.updateUrl !== undefined ? { updateUrl: a.updateUrl } : {}),
      ...(a.sendsAsUser === true ? { sendsAsUser: true } : {}),
      ...(a.startsChats === true ? { startsChats: true } : {}),
      ...(a.usesA2a === true ? { usesA2a: true } : {}),
      createdAt: a.createdAt,
      ...(a.lastUsedAt !== undefined ? { lastUsedAt: a.lastUsedAt } : {}),
      items: store.items(a.id).length,
      ...(updateError !== undefined ? { updateError } : {}),
    };
  };

  app.get(
    '/api/apps',
    authed(deps.registry, (_req, reply) =>
      answer(reply, () => ({ apps: store.apps().map(shown) })),
    ),
  );

  app.post(
    '/api/apps',
    authed(deps.registry, (req, reply) =>
      answer(reply, () => {
        const made = store.addApp(parse(ConnectedAppCreate, req.body));
        return { app: shown(made.app), key: made.key };
      }),
    ),
  );

  app.patch(
    '/api/apps/:id',
    authed<{ Params: { id: string } }>(deps.registry, (req, reply) =>
      answer(reply, () => {
        const changed = store.changeApp(req.params.id, parse(ConnectedAppChange, req.body));
        if (changed.usesA2a !== true) tasks.endWatches(changed.id, null);
        return { app: shown(changed) };
      }),
    ),
  );

  app.delete(
    '/api/apps/:id',
    authed<{ Params: { id: string } }>(deps.registry, (req, reply) =>
      answer(reply, async () => {
        const { id } = req.params;
        await tasks.forget(id, null, () => store.removeApp(id));
        updates.forget(id);
        return { ok: true };
      }),
    ),
  );
}
