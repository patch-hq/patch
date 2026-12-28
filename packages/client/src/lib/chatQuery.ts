// The chats a ChatQuery selects, a page at a time (spec/04 § Chat query). The server answers every
// list; this holds what a lifecycle view has loaded and nothing else, because these rows are not the
// chat store's business: they are drawn from, and acted on through, the server.
//
// A new query drops what was loaded and asks again; a request for an older query is aborted, so a
// slow answer can never land over a newer one. Only the text waits (a debounce) before a query goes
// out; filters and sort go at once. When chats moved the same number of rows is asked for again and
// swapped in whole, so a long list does not jump.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  canonicalQuery,
  groupKey,
  groupLabel,
  type ChatQuery,
  type ChatQueryRequest,
  type ChatQueryResponse,
  type ChatSortKey,
  type ChatSummaryRow,
} from '@patch/wire';
import type { ChatRow } from '../chat/row.js';
import { drawnRow } from './chatRows.js';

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

export type QueryItem = { head: string; label: string } | { row: QueryRow };

/** `rows` with a heading wherever the group of the sort changes. */
export function withHeadings(rows: readonly QueryRow[], by: ChatSortKey, now: number): QueryItem[] {
  const items: QueryItem[] = [];
  let last: string | null | undefined;
  for (const r of rows) {
    const key = groupKey({ ...r.chat, ...r }, by, now);
    if (key !== '' && key !== last) {
      items.push({ head: `${by}:${key ?? ''}`, label: groupLabel(key, by, now) });
    }
    last = key;
    items.push({ row: r });
  }
  return items;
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
  /** Why the page the reader scrolled to could not be read; the rows held stay (spec/12 § Loading). */
  moreError: string | null;
  loadMore(): void;
  /** Ask again: the first page if none came, the page that failed if one did, else every page held. */
  retry(): void;
}

export interface ChatQuerySource {
  queryChats(
    req: ChatQueryRequest,
    signal: AbortSignal,
  ): Promise<ChatQueryResponse<ChatSummaryRow>>;
  /** Changes whenever chats moved between sections, or the connection came back. */
  moved: number;
}

const isAbort = (e: unknown): boolean => e instanceof Error && e.name === 'AbortError';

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

export function useChatQuery(query: ChatQuery, source: ChatQuerySource): ChatQueryState {
  const text = useDebounced(query.text, TEXT_DEBOUNCE_MS);
  const key = canonicalQuery(text === query.text ? query : { ...query, text });
  // The query in force is rebuilt only when its description changes.
  const effective = useMemo<ChatQuery>(() => JSON.parse(key) as ChatQuery, [key]);

  const [loaded, setLoaded] = useState<Loaded>(NONE);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'more'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [moreError, setMoreError] = useState<string | null>(null);
  const inFlight = useRef<{ ctl: AbortController } | null>(null);
  const held = useRef(loaded);
  held.current = loaded;
  const moreFailed = useRef(false);
  moreFailed.current = moreError !== null;
  const queryChats = useRef(source.queryChats);
  queryChats.current = source.queryChats;

  const page = useCallback(
    async (from: Loaded, cursor: string | null, signal: AbortSignal): Promise<Loaded> => {
      const res = await queryChats.current(
        { query: effective, limit: QUERY_PAGE_SIZE, ...(cursor !== null ? { cursor } : {}) },
        signal,
      );
      return {
        rows: [...from.rows, ...res.chats.map(queryRow)],
        total: res.total,
        cursor: res.nextCursor,
      };
    },
    [effective],
  );

  /** `pages` pages from the start, or fewer if the query runs out. */
  const fromStart = useCallback(
    async (pages: number, signal: AbortSignal): Promise<Loaded> => {
      let got = await page(NONE, null, signal);
      for (let i = 1; i < pages && got.cursor !== null; i++) {
        got = await page(got, got.cursor, signal);
      }
      return got;
    },
    [page],
  );

  /** Run one request, replacing whichever was under way. */
  const run = useCallback(
    (kind: 'loading' | 'refresh' | 'more', work: (signal: AbortSignal) => Promise<Loaded>) => {
      inFlight.current?.ctl.abort();
      const ctl = new AbortController();
      inFlight.current = { ctl };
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
          setMoreError(null);
          finish();
        },
        (e: unknown) => {
          if (ctl.signal.aborted || isAbort(e)) return;
          setError((e as Error).message);
          if (kind === 'more') setMoreError((e as Error).message);
          finish();
        },
      );
    },
    [],
  );

  useEffect(() => {
    // Another query is another ask: the last one's failure is not this one's.
    setLoaded(NONE);
    setError(null);
    setMoreError(null);
    run('loading', (signal) => fromStart(1, signal));
    return () => inFlight.current?.ctl.abort();
  }, [fromStart, run]);

  const seenMoved = useRef(source.moved);
  useEffect(() => {
    if (seenMoved.current === source.moved) return;
    seenMoved.current = source.moved;
    run('refresh', (signal) =>
      fromStart(Math.ceil(held.current.rows.length / QUERY_PAGE_SIZE), signal),
    );
  }, [source.moved, fromStart, run]);

  const loadMore = useCallback(() => {
    if (held.current.cursor === null || inFlight.current !== null) return;
    run('more', (signal) => page(held.current, held.current.cursor, signal));
  }, [page, run]);

  const retry = useCallback(() => {
    const pages = Math.ceil(held.current.rows.length / QUERY_PAGE_SIZE);
    setError(null);
    setMoreError(null);
    if (held.current.total === null) run('loading', (signal) => fromStart(1, signal));
    else if (moreFailed.current && held.current.cursor !== null)
      run('more', (signal) => page(held.current, held.current.cursor, signal));
    else run('refresh', (signal) => fromStart(pages, signal));
  }, [fromStart, page, run]);

  return {
    query: effective,
    rows: loaded.rows,
    total: loaded.total,
    loading: phase === 'loading',
    loadingMore: phase === 'more',
    hasMore: loaded.cursor !== null,
    error,
    moreError,
    loadMore,
    retry,
  };
}
