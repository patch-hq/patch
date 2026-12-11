// Chat search REST (spec/01 § Endpoints, spec/03 § Chat search).
//
//   GET /api/chats/search?q=<query>&exclude=<filters>&limit=<n>&offset=<n>
//
// Searches every chat on every host — names and the full text of what was said
// — from the server's search index (`chat-search-index.ts`), so a chat on an
// offline host is found like any other. `exclude` leaves whole filter groups
// out of the hits; `counts` always says how many each group holds. Clients
// that predate `exclude` send `includeArchived` / `includeHidden`, which map
// onto it; their `fullText` is ignored, every search being full text.
//
// Every host is still named in `hosts[]` for those older clients. Auth is
// exactly the other chat routes': a live surface credential.

import type { FastifyInstance } from 'fastify';
import {
  CHAT_SEARCH_DEFAULT_LIMIT,
  CHAT_SEARCH_MAX_DEPTH,
  CHAT_SEARCH_MAX_LIMIT,
  CHAT_SEARCH_MIN_QUERY,
  ChatSearchFilter,
  searchFilterOf,
  type ChatSearchResponse,
} from '@patch/wire';
import type { Registry } from './registry.js';
import type { HostLink } from './host-link.js';
import type { ChatRegistry } from './chat-registry.js';
import { search, type SearchDeps } from './chat-search-hits.js';
import { authed } from './http/authed.js';

export interface ChatSearchRoutesDeps extends SearchDeps {
  registry: Registry;
  hostLink: Pick<HostLink, 'onlineHostIds'>;
  chatRegistry: ChatRegistry;
}

interface SearchQuery {
  q?: string;
  limit?: string;
  offset?: string;
  exclude?: string;
  includeArchived?: string;
  includeHidden?: string;
  fullText?: string;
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

function flagParam(raw: string | undefined, name: string): boolean {
  if (raw === undefined || raw === '') return false;
  if (!['true', 'false', '1', '0'].includes(raw))
    throw new BadQuery(`${name} must be true or false`);
  return raw === 'true' || raw === '1';
}

/** The groups left out: `exclude` when sent, else what an older client's two flags imply; nothing when neither is sent. */
function excludedOf(q: SearchQuery): Set<ChatSearchFilter> {
  if (q.exclude !== undefined) {
    return new Set(
      q.exclude
        .split(',')
        .filter((f) => f !== '')
        .map((f) => {
          const parsed = ChatSearchFilter.safeParse(f);
          if (!parsed.success) throw new BadQuery(`exclude has an unknown filter: ${f}`);
          return parsed.data;
        }),
    );
  }
  const excluded = new Set<ChatSearchFilter>();
  if (q.includeArchived !== undefined && !flagParam(q.includeArchived, 'includeArchived'))
    excluded.add('archived');
  if (q.includeHidden !== undefined && !flagParam(q.includeHidden, 'includeHidden'))
    excluded.add('hidden');
  return excluded;
}

export function registerChatSearchRoutes(app: FastifyInstance, deps: ChatSearchRoutesDeps): void {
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
      try {
        limit = intParam(q.limit, 'limit', CHAT_SEARCH_DEFAULT_LIMIT, CHAT_SEARCH_MAX_LIMIT);
        offset = intParam(q.offset, 'offset', 0, CHAT_SEARCH_MAX_DEPTH - 1);
        flagParam(q.fullText, 'fullText');
        excluded = excludedOf(q);
      } catch (err) {
        if (!(err instanceof BadQuery)) throw err;
        return reply.code(400).send({ error: 'invalid_query', message: err.message });
      }
      const found = search(deps, query);
      const searched = deps.chatRegistry.list({ section: 'all' });
      const shown = found.hits.filter((h) => {
        const filter = searchFilterOf(h.section);
        return filter !== null && !excluded.has(filter);
      });
      const end = offset + limit;
      const body: ChatSearchResponse = {
        query,
        hits: found.withSnippets(shown.slice(offset, Math.min(end, CHAT_SEARCH_MAX_DEPTH))),
        total: shown.length,
        nextOffset: end < Math.min(shown.length, CHAT_SEARCH_MAX_DEPTH) ? end : null,
        counts: found.counts,
        indexing: deps.chatLogStore.search.indexing,
        hosts: hostIds().map((hostId) => ({
          hostId,
          hostName: deps.registry.hostName(hostId) ?? null,
          state: 'searched',
          searchedChats: searched.filter((c) => c.hostId === hostId).length,
        })),
      };
      return reply.code(200).send(body);
    }),
  );

  function hostIds(): string[] {
    const ids = deps.registry.registeredHostIds();
    for (const linked of deps.hostLink.onlineHostIds()) {
      if (!ids.includes(linked)) ids.push(linked);
    }
    return ids;
  }
}
