// Reading and acting on chats by query (spec/01 § Endpoints, spec/04 § Chat query).
//
//   POST /api/chats/query  {query, limit, cursor?} → {chats, total, totalCapped, nextCursor}
//   POST /api/chats/bulk   {action, target}        → {done, skipped[]} | 409 {total}
//   GET  /api/chats/counts                         → the section totals
//   GET  /api/chats?…                              → the query the old params mean
//
// `limit: 0` is a count; `GET /api/chats` without a limit is one page of the most a limit allows, and an
// offset reaches no deeper than QUERY_DEPTH. A count is exact up to a cap, and `totalCapped` says when it is
// not. A page's `nextCursor` is valid only with the same `query`; another is a 400. Every route answers from
// the database; no host is asked.
import type { FastifyInstance } from 'fastify';
import {
  BulkRequest,
  CHAT_QUERY_MAX_LIMIT,
  ChatQueryRequest,
  voiceAppChatRow,
  type ChatSection,
} from '@patch/wire';
import type { ChatSummary } from '@patch/wire';
import type { Permissions } from './permissions/permit.js';
import type { Registry } from './registry.js';
import { senderOf, isVoiceOnly } from './caller/caller.js';
import { authed, called } from './http/authed.js';
import { runBulk, type BulkDeps } from './chat-bulk.js';
import { parseListParams } from './chat-list-params.js';
import { QUERY_DEPTH, runQuery } from './chat-query-run.js';

export type ChatQueryRoutesDeps = BulkDeps & {
  registry: Registry;
  permissions: Pick<Permissions, 'sees'>;
};

/** The sections a collapsed sidebar row carries a number for. */
const COUNTED_SECTIONS = [
  'archived',
  'snoozed',
  'hidden',
  'deleted',
] as const satisfies readonly ChatSection[];

export function registerChatQueryRoutes(app: FastifyInstance, deps: ChatQueryRoutesDeps): void {
  const withMark = (row: ChatSummary): ChatSummary => deps.chatState.withReadSeq(row);
  app.post(
    '/api/chats/query',
    authed(deps.registry, async (req, reply) => {
      const parsed = ChatQueryRequest.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
      }
      const { query, limit, cursor } = parsed.data;
      const page = await runQuery(deps, query, { limit, ...(cursor ? { cursor } : {}) });
      if ('error' in page) return reply.code(400).send({ error: page.error });
      const { chats, total, totalCapped, nextCursor } = page;
      return reply.code(200).send({ chats: chats.map(withMark), total, totalCapped, nextCursor });
    }),
  );

  app.post(
    '/api/chats/bulk',
    authed(deps.registry, async (req, reply, auth) => {
      const parsed = BulkRequest.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
      }
      const outcome = await runBulk(deps, senderOf(auth), parsed.data);
      return reply.code(outcome.status).send(outcome.body);
    }),
  );

  // Registered before `/api/chats/:id`; the router prefers the static segment either way.
  app.get(
    '/api/chats/counts',
    authed(deps.registry, async (_req, reply) => {
      const counts = await Promise.all(
        COUNTED_SECTIONS.map(async (section) => [
          section,
          (await deps.store.roster.count({ section })).count,
        ]),
      );
      return reply.code(200).send(Object.fromEntries(counts));
    }),
  );

  app.get(
    '/api/chats',
    called(async (req, reply, caller) => {
      const params = parseListParams(new URL(req.url, 'http://_').searchParams);
      if ('error' in params) return reply.code(400).send(params);
      const { query, cursor, offset } = params;
      const limit = params.limit ?? CHAT_QUERY_MAX_LIMIT;
      const skip = offset ?? 0;
      if (skip + limit > QUERY_DEPTH) {
        return reply.code(400).send({ error: `offset + limit must be at most ${QUERY_DEPTH}` });
      }
      const page = await runQuery(deps, query, {
        limit,
        skip,
        ...(cursor !== undefined ? { cursor } : {}),
      });
      if ('error' in page) return reply.code(400).send({ error: page.error });
      // An agent on a host too old to ask is shown the chats it reaches unasked, so its page may be short.
      const sees = caller.kind === 'agent' ? await deps.permissions.sees(caller) : () => true;
      const chats = page.chats.filter(sees);
      const { nextCursor } = page;
      // `nextOffset` is for clients that page by offset.
      const nextOffset = nextCursor === null ? null : skip + page.chats.length;
      // A voice-only app is shown what its chat list draws and no more (spec/07 § What its credential can do).
      const shown = isVoiceOnly(caller) ? chats.map(voiceAppChatRow) : chats.map(withMark);
      return reply.code(200).send({ chats: shown, nextCursor, nextOffset });
    }),
  );
}
