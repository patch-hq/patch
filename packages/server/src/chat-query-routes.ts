// Reading and acting on chats by query (spec/01 § Endpoints, spec/04 § Chat query).
//
//   POST /api/chats/query  {query, limit, cursor?} → {chats, total, nextCursor}
//   POST /api/chats/bulk   {action, target}        → {done, skipped[]} | 409 {total}
//   GET  /api/chats/counts                         → the section totals
//   GET  /api/chats?…                              → the query the old params mean
//
// `limit: 0` is a count. A page's `nextCursor` is valid only with the same
// `query`; another is a 400. Every route answers from the server's index (and
// its record, for `text`); no host is asked.
import type { FastifyInstance } from 'fastify';
import { BulkRequest, ChatQueryRequest, voiceAppChatRow, type ChatSection } from '@patch/wire';
import type { ChatSummary } from './chat-registry.js';
import type { Registry } from './registry.js';
import { authed } from './http/authed.js';
import { runBulk, type BulkDeps } from './chat-bulk.js';
import { parseListParams } from './chat-list-params.js';
import { pageOf, resolveQuery, type QueryDeps } from './chat-query-run.js';

export type ChatQueryRoutesDeps = BulkDeps & QueryDeps & { registry: Registry };

/** The sections a collapsed sidebar row carries a number for. */
const COUNTED_SECTIONS = [
  'archived',
  'snoozed',
  'hidden',
  'deleted',
  'automations',
] as const satisfies readonly ChatSection[];

export function registerChatQueryRoutes(app: FastifyInstance, deps: ChatQueryRoutesDeps): void {
  const withMark = (row: ChatSummary): ChatSummary => deps.chatRegistry.withReadSeq(row);
  app.post(
    '/api/chats/query',
    authed(deps.registry, async (req, reply) => {
      const parsed = ChatQueryRequest.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
      }
      const { query, limit, cursor } = parsed.data;
      const page = pageOf(resolveQuery(deps, query), query, {
        limit,
        ...(cursor !== undefined ? { cursor } : {}),
      });
      if ('error' in page) return reply.code(400).send({ error: page.error });
      return reply.code(200).send({ ...page, chats: page.chats.map(withMark) });
    }),
  );

  app.post(
    '/api/chats/bulk',
    authed(deps.registry, async (req, reply, auth) => {
      const parsed = BulkRequest.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
      }
      const outcome = await runBulk(deps, auth.surfaceId, parsed.data);
      return reply.code(outcome.status).send(outcome.body);
    }),
  );

  // Registered before `/api/chats/:id`; the router prefers the static segment either way.
  app.get(
    '/api/chats/counts',
    authed(deps.registry, async (_req, reply) => {
      const totals = Object.fromEntries(
        COUNTED_SECTIONS.map((section) => [section, deps.chatRegistry.list({ section }).length]),
      );
      return reply.code(200).send(totals);
    }),
  );

  app.get(
    '/api/chats',
    authed(deps.registry, async (req, reply, auth) => {
      const params = parseListParams(new URL(req.url, 'http://_').searchParams);
      if ('error' in params) return reply.code(400).send(params);
      const { query, limit, cursor, offset } = params;
      const page = pageOf(resolveQuery(deps, query), query, {
        limit,
        ...(cursor !== undefined ? { cursor } : {}),
        ...(offset !== undefined ? { offset } : {}),
      });
      if ('error' in page) return reply.code(400).send({ error: page.error });
      const { chats, nextCursor } = page;
      // `nextOffset` is for clients that page by offset.
      const nextOffset = nextCursor === null ? null : (offset ?? 0) + chats.length;
      // A voice-only app is shown what its chat list draws and no more (spec/07 § What its credential can do).
      const shown =
        auth.surfaceKind === 'voice-app' ? chats.map(voiceAppChatRow) : chats.map(withMark);
      return reply.code(200).send({ chats: shown, nextCursor, nextOffset });
    }),
  );
}
