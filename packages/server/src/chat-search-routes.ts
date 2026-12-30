// Chat search REST (spec/01 § Endpoints, spec/03 § Chat search).
//
//   GET /api/chats/search?q=<query>&exclude=<filters>&sort=<key>&dir=<asc|desc>&limit=<n>&offset=<n>
//
// Searches every chat on every host — names and the full text of what was said
// — from the database's search, so a chat on an offline host is found like any other.
// Past the first CHAT_SEARCH_MAX_DEPTH hits there is no next page. `exclude` leaves whole filter groups
// out of the hits; `counts` always says how many each group holds. `sort` orders
// the hits by a chat query sort key; without it they are ranked. Auth is
// exactly the other chat routes': a live surface credential.

import type { FastifyInstance } from 'fastify';
import {
  CHAT_SEARCH_DEFAULT_LIMIT,
  CHAT_SEARCH_MAX_DEPTH,
  CHAT_SEARCH_MAX_LIMIT,
  CHAT_SEARCH_MIN_QUERY,
  ChatSearchFilter,
  ChatSort,
  parseSearchQuery,
  type ChatSearchResponse,
  type ChatSection,
} from '@patch/wire';
import type { Registry } from './registry.js';
import { runQuery, type QueryDeps } from './chat-query-run.js';
import { toSearchHit } from './chat-search-hits.js';
import { authed } from './http/authed.js';

export interface ChatSearchRoutesDeps extends QueryDeps {
  registry: Registry;
}

interface SearchQuery {
  q?: string;
  limit?: string;
  offset?: string;
  exclude?: string;
  sort?: string;
  dir?: string;
}

class BadQuery extends Error {}

function intParam(raw: string | undefined, name: string, fallback: number, max: number): number {
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < (name === 'limit' ? 1 : 0) || n > max) {
    throw new BadQuery(`${name} must be an integer ${name === 'limit' ? 1 : 0}..${max}`);
  }
  return n;
}

/** The groups left out: those `exclude` names; nothing when it is not sent. */
function excludedOf(q: SearchQuery): Set<ChatSearchFilter> {
  return new Set(
    (q.exclude ?? '')
      .split(',')
      .filter((f) => f !== '')
      .map((f) => {
        const parsed = ChatSearchFilter.safeParse(f);
        if (!parsed.success) throw new BadQuery(`exclude has an unknown filter: ${f}`);
        return parsed.data;
      }),
  );
}

/** The order asked for; undefined leaves the hits ranked. */
function sortOf({ sort, dir }: SearchQuery): ChatSort | undefined {
  if (sort === undefined && dir === undefined) return undefined;
  const parsed = ChatSort.safeParse({ by: sort, dir });
  if (!parsed.success) throw new BadQuery('sort must be a chat sort key, and dir asc or desc');
  return parsed.data;
}

const FILTERS = [
  'active',
  'snoozed',
  'archived',
  'hidden',
] as const satisfies readonly ChatSection[];

export function registerChatSearchRoutes(app: FastifyInstance, deps: ChatSearchRoutesDeps): void {
  const { roster } = deps.store;
  app.get(
    '/api/chats/search',
    authed<{ Querystring: SearchQuery }>(deps.registry, async (req, reply) => {
      const q = req.query ?? {};
      const query = (q.q ?? '').toString().trim();
      if (query.length < CHAT_SEARCH_MIN_QUERY) {
        return reply.code(400).send({
          error: 'query_too_short',
          message: `q must be at least ${CHAT_SEARCH_MIN_QUERY} characters`,
        });
      }
      let limit: number;
      let offset: number;
      let excluded: Set<ChatSearchFilter>;
      let sort: ChatSort | undefined;
      try {
        limit = intParam(q.limit, 'limit', CHAT_SEARCH_DEFAULT_LIMIT, CHAT_SEARCH_MAX_LIMIT);
        offset = intParam(q.offset, 'offset', 0, CHAT_SEARCH_MAX_DEPTH - 1);
        excluded = excludedOf(q);
        sort = sortOf(q);
      } catch (err) {
        if (!(err instanceof BadQuery)) throw err;
        return reply.code(400).send({ error: 'invalid_query', message: err.message });
      }
      const shown = FILTERS.filter((f) => !excluded.has(f));
      const end = Math.min(offset + limit, CHAT_SEARCH_MAX_DEPTH);
      const found =
        shown.length === 0
          ? { chats: [], total: 0, totalCapped: false, nextCursor: null, hits: new Map() }
          : await runQuery(
              deps,
              { section: shown, text: query, ...(sort === undefined ? {} : { sort }) },
              { limit: end - offset, skip: offset },
            );
      if ('error' in found) throw new Error(found.error);
      const chatIds = [...found.hits.keys()];
      const terms = parseSearchQuery(query);
      const counts = Object.fromEntries(
        await Promise.all(
          FILTERS.map(async (section) => [
            section,
            chatIds.length === 0 ? 0 : (await roster.count({ section }, chatIds)).count,
          ]),
        ),
      ) as ChatSearchResponse['counts'];
      const body: ChatSearchResponse = {
        query,
        hits: found.chats
          .map((chat) => toSearchHit(chat, found.hits.get(chat.chatId)!, terms, roster))
          .filter((hit) => hit.section !== 'manager'),
        total: found.total,
        totalCapped: found.totalCapped,
        nextOffset: found.nextCursor !== null && end < CHAT_SEARCH_MAX_DEPTH ? end : null,
        counts,
        indexing: null,
      };
      return reply.code(200).send(body);
    }),
  );
}
