// Answering a chat query (spec/04 § Chat query): the structured section and
// filters pick the candidates from the in-memory index, the query's text is
// matched against the search index for those alone, and a page is cut from the
// ordered result by a position cursor. Nothing is cached between calls: each is
// a filter and a sort over the index.
import { parseText, matchText } from './chat-text-match.js';
import type { ChatQuery } from '@patch/wire';
import type { ChatLogStore } from './chat-log-store.js';
import type { ChatRegistry } from './chat-registry.js';
import type { ChatSummary } from './chat-summary.js';
import { rankOf, rankRows, type Relevance } from './chat-query.js';
import { decodeCursor, encodeCursor } from './chat-query-cursor.js';

export interface QueryDeps {
  chatRegistry: ChatRegistry;
  chatLogStore: Pick<ChatLogStore, 'search'>;
}

export interface Resolved {
  rows: ChatSummary[];
  relevance: Relevance;
}

/** Every chat the query selects, unordered. A chat whose name matches outranks one matched by a message. */
export function resolveQuery(deps: QueryDeps, query: ChatQuery): Resolved {
  const candidates = deps.chatRegistry.list(query);
  if (query.text === undefined) return { rows: candidates, relevance: () => 0 };
  const found = matchText(candidates, parseText(query.text), deps.chatLogStore.search);
  return {
    rows: candidates.filter((c) => found.has(c.chatId)),
    relevance: (chatId) => (found.get(chatId)?.name ? 1 : 0),
  };
}

export interface Page {
  chats: ChatSummary[];
  total: number;
  nextCursor: string | null;
}

/**
 * One page of the resolved rows. `limit` of `undefined` is every row after the
 * cursor. `offset` skips rows by count instead, for clients that predate the
 * cursor; it is never combined with one.
 */
export function pageOf(
  resolved: Resolved,
  query: ChatQuery,
  opts: { limit: number | undefined; cursor?: string; offset?: number },
): Page | { error: string } {
  const rank = rankOf(query, resolved.relevance);
  let after;
  if (opts.cursor !== undefined) {
    const decoded = decodeCursor(opts.cursor, query, rank.size);
    if ('error' in decoded) return decoded;
    after = decoded.key;
  }
  const total = resolved.rows.length;
  if (opts.limit === 0) return { chats: [], total, nextCursor: null };
  const ranked = rankRows(resolved.rows, rank, after);
  const start = opts.offset ?? 0;
  const end = opts.limit === undefined ? undefined : start + opts.limit;
  const page = ranked.slice(start, end);
  const more = end !== undefined && end < ranked.length;
  const last = page[page.length - 1];
  return {
    chats: page.map((k) => k.row),
    total,
    nextCursor: more && last !== undefined ? encodeCursor(query, last.key) : null,
  };
}
