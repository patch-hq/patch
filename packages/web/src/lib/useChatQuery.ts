// The chats a ChatQuery selects, a page at a time (spec/04 § Chat query). The
// server answers every list; this holds what a lifecycle view has loaded and
// nothing else, apart from the chat store, because these rows are not that
// store's business: they are drawn from, and acted on through, the server.
//
// A new query drops what was loaded and asks again; a request for an older
// query is aborted, so a slow answer can never land over a newer one. Only the
// text waits (a debounce) before a query goes out; filters and sort go at once.
// When chats moved (`chats.moved`) the same number of rows is asked for again
// and swapped in whole, so a long list does not jump.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { canonicalQuery, type ChatQuery } from '@patch/wire';
import { api } from '../api/rest.js';
import type { ChatSummaryRow } from '../api/rest.js';
import type { ChatRow } from '../stores/types.js';
import { drawnRow } from './queryRows.js';
import { useRefetchOnChatsMoved } from './chatsMoved.js';

export const QUERY_PAGE_SIZE = 100;
export const TEXT_DEBOUNCE_MS = 250;

/** A row as the view draws it, with the times a heading groups by. */
export interface QueryRow {
  chat: ChatRow;
  archivedAt?: number;
  deletedAt?: number;
}

export function queryRow(c: ChatSummaryRow): QueryRow {
  return {
    chat: drawnRow(c),
    ...(c.archivedAt !== undefined ? { archivedAt: c.archivedAt } : {}),
    ...(c.deletedAt !== undefined ? { deletedAt: c.deletedAt } : {}),
  };
}

export interface ChatQueryState {
  /** The query the rows answer: the one asked for, once its text has settled. */
  query: ChatQuery;
  rows: QueryRow[];
  /** How many chats the query matches; `null` until the first answer. */
  total: number | null;
  /** The first page for this query is on its way. */
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  error: string | null;
  loadMore(): void;
}

const isAbort = (e: unknown): boolean => e instanceof DOMException && e.name === 'AbortError';

function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    if (value === settled) return;
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, settled, ms]);
  return settled;
}

interface Loaded {
  rows: QueryRow[];
  total: number | null;
  cursor: string | null;
}
const NONE: Loaded = { rows: [], total: null, cursor: null };

/** `pages` pages from the start, or fewer if the query runs out. */
async function fetchFromStart(
  query: ChatQuery,
  pages: number,
  signal: AbortSignal,
): Promise<Loaded> {
  const rows: QueryRow[] = [];
  let cursor: string | null = null;
  let total = 0;
  let fetched = 0;
  do {
    const page = await api.queryChats(
      { query, limit: QUERY_PAGE_SIZE, ...(cursor !== null ? { cursor } : {}) },
      signal,
    );
    rows.push(...page.chats.map(queryRow));
    total = page.total;
    cursor = page.nextCursor;
  } while (cursor !== null && ++fetched < pages);
  return { rows, total, cursor };
}

export function useChatQuery(query: ChatQuery): ChatQueryState {
  const text = useDebounced(query.text, TEXT_DEBOUNCE_MS);
  const key = canonicalQuery(text === query.text ? query : { ...query, text });
  // The query in force is rebuilt only when its description changes.
  const effective = useMemo<ChatQuery>(() => JSON.parse(key) as ChatQuery, [key]);

  const [loaded, setLoaded] = useState<Loaded>(NONE);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'more'>('loading');
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef<{ ctl: AbortController; kind: 'loading' | 'refresh' | 'more' } | null>(
    null,
  );
  const held = useRef(loaded);
  held.current = loaded;

  /** Run one request, replacing whichever was under way. */
  const run = useCallback(
    (kind: 'loading' | 'refresh' | 'more', work: (signal: AbortSignal) => Promise<Loaded>) => {
      inFlight.current?.ctl.abort();
      const ctl = new AbortController();
      const mine = { ctl, kind };
      inFlight.current = mine;
      setPhase(kind === 'refresh' ? 'ready' : kind);
      const finish = (): void => {
        inFlight.current = null;
        setPhase('ready');
      };
      work(ctl.signal).then(
        (next) => {
          if (ctl.signal.aborted) return;
          setLoaded(next);
          setError(null);
          finish();
        },
        (e: unknown) => {
          if (ctl.signal.aborted || isAbort(e)) return;
          setError((e as Error).message);
          finish();
        },
      );
    },
    [],
  );

  useEffect(() => {
    setLoaded(NONE);
    run('loading', (signal) => fetchFromStart(effective, 1, signal));
    return () => inFlight.current?.ctl.abort();
  }, [effective, run]);

  const refetch = useCallback(() => {
    run('refresh', (signal) =>
      fetchFromStart(effective, Math.ceil(held.current.rows.length / QUERY_PAGE_SIZE), signal),
    );
  }, [effective, run]);
  useRefetchOnChatsMoved(refetch);

  const loadMore = useCallback(() => {
    const { cursor, rows } = held.current;
    if (cursor === null || inFlight.current !== null) return;
    run('more', async (signal) => {
      const page = await api.queryChats(
        { query: effective, limit: QUERY_PAGE_SIZE, cursor },
        signal,
      );
      return {
        rows: [...rows, ...page.chats.map(queryRow)],
        total: page.total,
        cursor: page.nextCursor,
      };
    });
  }, [effective, run]);

  return {
    query: effective,
    rows: loaded.rows,
    total: loaded.total,
    loading: phase === 'loading',
    loadingMore: phase === 'more',
    hasMore: loaded.cursor !== null,
    error,
    loadMore,
  };
}
