// Answering a chat query (spec/04 § Chat query): the structure of the query is the roster's, indexed and paged
// by key. A query with text first asks the search which chats it finds, at most QUERY_DEPTH of them, and the
// roster then selects and orders among those. Nothing is held between calls.
import { CHAT_SEARCH_MAX_LIMIT, type ChatQuery } from '@patch/wire';
import type { ChatSummary } from './chat-summary.js';
import { decodeCursor, encodeCursor } from './chat-query-cursor.js';
import { compareKeys, cursorOf, InvalidCursor, keyOfCursor, type SearchHit } from './search.js';
import type { Store } from './store.js';

/** The most chats a text query looks at, and the deepest a page can reach by offset. */
export const QUERY_DEPTH = 1000;

export interface QueryDeps {
  store: Pick<Store, 'roster' | 'search'>;
}

export interface QueryPage {
  chats: ChatSummary[];
  total: number;
  totalCapped: boolean;
  nextCursor: string | null;
  /** How the search matched each chat of a text query; empty without text. */
  hits: ReadonlyMap<string, SearchHit>;
}

export interface QueryAsk {
  limit: number;
  cursor?: string;
  /** Rows to skip, for clients that page by offset; not combined with a cursor. */
  skip?: number;
}

type Structure = Omit<ChatQuery, 'text'>;
type Search = Pick<Store['search'], 'search'>;

const BAD_CURSOR = 'cursor is not a valid chat query cursor';

/** The search's hits for `text`, best first, up to QUERY_DEPTH. */
export async function candidates(
  search: Search,
  text: string,
): Promise<{ hits: SearchHit[]; capped: boolean }> {
  const hits: SearchHit[] = [];
  let cursor: string | undefined;
  let capped = false;
  do {
    const page = await search.search(text, {
      limit: CHAT_SEARCH_MAX_LIMIT,
      ...(cursor === undefined ? {} : { cursor }),
    });
    hits.push(...page.hits);
    capped ||= page.capped;
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined && hits.length < QUERY_DEPTH);
  return { hits: hits.slice(0, QUERY_DEPTH), capped: capped || cursor !== undefined };
}

export async function runQuery(
  deps: QueryDeps,
  query: ChatQuery,
  ask: QueryAsk,
): Promise<QueryPage | { error: string }> {
  let inner: string | undefined;
  if (ask.cursor !== undefined) {
    const decoded = decodeCursor(ask.cursor, query);
    if ('error' in decoded) return decoded;
    inner = decoded.at;
  }
  const skip = inner === undefined ? (ask.skip ?? 0) : 0;
  const { text, ...structure } = query;
  const at = { limit: ask.limit, skip, ...(inner === undefined ? {} : { inner }) };
  try {
    return text === undefined
      ? await plain(deps, query, structure, at)
      : await withText(deps, query, structure, text, at);
  } catch (err) {
    if (err instanceof SyntaxError || err instanceof InvalidCursor) return { error: BAD_CURSOR };
    throw err;
  }
}

interface At {
  limit: number;
  skip: number;
  inner?: string;
}

const NO_HITS: ReadonlyMap<string, SearchHit> = new Map();

async function plain(
  { store }: QueryDeps,
  query: ChatQuery,
  structure: Structure,
  at: At,
): Promise<QueryPage> {
  const { count, capped } = await store.roster.count(structure);
  const empty = { chats: [], total: count, totalCapped: capped, nextCursor: null, hits: NO_HITS };
  if (at.limit === 0) return empty;
  const page = await store.roster.list(structure, {
    limit: at.skip + at.limit,
    ...(at.inner === undefined ? {} : { cursor: at.inner }),
  });
  return {
    ...empty,
    chats: page.chats.slice(at.skip),
    nextCursor: page.next === null ? null : encodeCursor(query, page.next),
  };
}

async function withText(
  { store }: QueryDeps,
  query: ChatQuery,
  structure: Structure,
  text: string,
  at: At,
): Promise<QueryPage> {
  const found = await candidates(store.search, text);
  const chatIds = found.hits.map((h) => h.chatId);
  const hits = new Map(found.hits.map((h) => [h.chatId, h]));
  const { count, capped } =
    chatIds.length === 0
      ? { count: 0, capped: false }
      : await store.roster.count(structure, chatIds);
  const empty = {
    chats: [],
    total: count,
    totalCapped: capped || found.capped,
    nextCursor: null,
    hits,
  };
  if (at.limit === 0 || count === 0) return empty;
  const { sort, ...unsorted } = structure;
  const need = at.skip + at.limit;

  if (sort !== undefined && sort.by !== 'relevance') {
    const page = await store.roster.list(structure, {
      chatIds,
      limit: need,
      ...(at.inner === undefined ? {} : { cursor: at.inner }),
    });
    return {
      ...empty,
      chats: page.chats.slice(at.skip),
      nextCursor: page.next === null ? null : encodeCursor(query, page.next),
    };
  }

  const sign = sort?.dir === 'asc' ? -1 : 1;
  let ordered = sign === 1 ? found.hits : [...found.hits].reverse();
  if (at.inner !== undefined) {
    const key = keyOfCursor(at.inner);
    ordered = ordered.filter((h) => sign * compareKeys(h, key) > 0);
  }
  const rows: ChatSummary[] = [];
  for (let i = 0; i < ordered.length && rows.length <= need; i += CHAT_SEARCH_MAX_LIMIT) {
    const chunk = ordered.slice(i, i + CHAT_SEARCH_MAX_LIMIT);
    const page = await store.roster.list(unsorted, {
      chatIds: chunk.map((h) => h.chatId),
      limit: chunk.length,
    });
    const present = new Map(page.chats.map((c) => [c.chatId, c]));
    for (const h of chunk) {
      const row = present.get(h.chatId);
      if (row !== undefined) rows.push(row);
    }
  }
  const chats = rows.slice(at.skip, need);
  const last = chats.at(-1);
  return {
    ...empty,
    chats,
    nextCursor:
      rows.length > need && last !== undefined
        ? encodeCursor(query, cursorOf(hits.get(last.chatId)!))
        : null,
  };
}
