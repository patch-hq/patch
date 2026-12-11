// Answering a chat query (spec/04 § Chat query): the structured section and
// filters pick the candidates from the in-memory index, the query's text is
// read against the record for those alone, and a page is cut from the ordered
// result by a position cursor. Nothing is cached between calls: each is a
// filter and a sort over the index.
import { parseText, matchChatText, relevanceOf } from './chat-text-match.js';
import type { ChatQuery } from '@patch/wire';
import type { ChatLogStore } from './chat-log-store.js';
import type { ChatRegistry, ChatSummary } from './chat-registry.js';
import { rankOf, rankRows, type Relevance } from './chat-query.js';
import { decodeCursor, encodeCursor } from './chat-query-cursor.js';

export interface QueryDeps {
  chatRegistry: ChatRegistry;
  chatLogStore: Pick<ChatLogStore, 'searchMessages'>;
}

/** Chats between two turns of the event loop while a record is read. */
const TEXT_BATCH = 50;

export interface Resolved {
  rows: ChatSummary[];
  relevance: Relevance;
}

/** Every chat the query selects, unordered. Reading the record is the only slow part, and it yields. */
export async function resolveQuery(deps: QueryDeps, query: ChatQuery): Promise<Resolved> {
  const candidates = deps.chatRegistry.list(query);
  if (query.text === undefined) return { rows: candidates, relevance: () => 0 };
  const text = parseText(query.text);
  const scores = new Map<string, number>();
  const rows: ChatSummary[] = [];
  for (const [i, chat] of candidates.entries()) {
    if (i % TEXT_BATCH === 0) await new Promise<void>((resolve) => setImmediate(resolve));
    const m = matchChatText(chat, text, deps.chatLogStore);
    if (!m.any) continue;
    rows.push(chat);
    scores.set(chat.chatId, relevanceOf(chat, m, text));
  }
  return { rows, relevance: (chatId) => scores.get(chatId) ?? 0 };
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
