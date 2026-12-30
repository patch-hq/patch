// App items over HTTP (spec/01 § App items). Three callers: the app, which
// proves itself with its own key and reaches only its own items; the agent's
// `patch_post`, relayed by the host, which names the chat; and the person, who
// connects and removes apps in Settings.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import { z } from 'zod';
import {
  AppItemMessage,
  AppItemTie,
  AppPostBody,
  ConnectedAppCreate,
  type AppItemView,
  type ConnectedApp,
} from '@patch/wire';
import type { HostLink } from '../host-link.js';
import type { Registry } from '../registry.js';
import type { Roster } from '../roster.js';
import { authed, called } from '../http/authed.js';
import { AppItemError, type AppItemStore, type StoredApp, type StoredItem } from './store.js';
import { isRestarting, stateOf } from './state.js';
import type { AppUpdates } from './updates.js';

const ITEM_ID_MAX = 200;
const AgentPost = z.object({ chatId: z.string().min(1) }).passthrough();

export interface AppItemRoutesDeps {
  logger: Logger;
  registry: Registry;
  roster: Pick<Roster, 'get'>;
  hostLink: Pick<HostLink, 'send'>;
  store: AppItemStore;
  updates: AppUpdates;
  publicUrl: () => string;
  idGenerator: () => string;
  now: () => number;
}

/** What the agent reads: which app and item it is about, the words, and how to answer there. */
export function itemMessage(app: StoredApp, item: StoredItem, message: string): string {
  return (
    `About "${item.title}" in ${app.name} (item ${item.ref}):\n\n${message}\n\n` +
    `[${app.name} shows the user only what you post with patch_post, with item "${item.ref}". ` +
    'Post when you need something from them, when you have a result, and when the work is finished.]'
  );
}

export function registerAppItemRoutes(app: FastifyInstance, deps: AppItemRoutesDeps): void {
  const { store, updates, logger } = deps;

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

  const view = async (item: StoredItem): Promise<AppItemView> => {
    const row = await deps.roster.get(item.chatId);
    const state = stateOf(item, row, {
      alone: store.itemsOfChat(item.chatId).length === 1,
      now: deps.now(),
    });
    // What the app is told is what stands through a restart.
    if (row && !isRestarting(row)) store.seen(item, state);
    const origin = deps.publicUrl().replace(/\/+$/, '');
    return {
      id: item.id,
      chatId: item.chatId,
      title: item.title,
      ...(item.url !== undefined ? { url: item.url } : {}),
      state,
      lastActiveAt: row?.lastActivityAt ?? null,
      chatUrl: origin === '' ? null : `${origin}/app/chats/${encodeURIComponent(item.chatId)}`,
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
        const key = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
        const from = store.appOf(key);
        if (!from) throw new AppItemError(401, 'not the key of a connected app');
        return handler(from, req, reply);
      });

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
      if (req.params.id.length > ITEM_ID_MAX) {
        throw new AppItemError(400, `an item's id is at most ${ITEM_ID_MAX} characters`);
      }
      const body = parse(AppItemTie, req.body);
      const row = await deps.roster.get(body.chatId);
      if (!row || row.status === 'deleted') throw new AppItemError(404, `no chat ${body.chatId}`);
      return view(store.tie(from.id, req.params.id, body));
    }),
  );

  app.delete(
    '/api/app/items/:id',
    byKey((from, req) => {
      store.untie(from.id, req.params.id);
      return { ok: true };
    }),
  );

  app.post(
    '/api/app/items/:id/messages',
    byKey(async (from, req) => {
      const body = parse(AppItemMessage, req.body);
      if (body.byUser === true && from.sendsAsUser !== true) {
        throw new AppItemError(403, `${from.name} may not send messages as the user`);
      }
      const item = store.item(from.id, req.params.id);
      const row = await deps.roster.get(item.chatId);
      if (!row || row.status === 'deleted') throw new AppItemError(410, 'the chat is gone');
      const localId = body.id === undefined ? deps.idGenerator() : `app-${from.id}-${body.id}`;
      const sent = deps.hostLink.send(`app-${from.id}`, {
        type: 'chat.input',
        chatId: item.chatId,
        message: itemMessage(from, item, body.message),
        localId,
        ...(body.byUser === true ? {} : { origin: 'machine' as const }),
      });
      if (!sent) throw new AppItemError(503, 'No host took the message');
      // Read again: it may have been written while the chat was looked up.
      store.sent(store.item(from.id, item.id), body.byUser === true);
      updates.changed(from.id, item.id);
      return { ok: true, id: localId };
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

  app.delete(
    '/api/apps/:id',
    authed<{ Params: { id: string } }>(deps.registry, (req, reply) =>
      answer(reply, () => {
        store.removeApp(req.params.id);
        updates.forget(req.params.id);
        return { ok: true };
      }),
    ),
  );
}
