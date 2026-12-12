// The chats a ChatQuery selects, a page at a time (spec/04 § Chat query). The
// server answers every list; this holds what a lifecycle screen has loaded and
// nothing else: these rows are drawn from, and acted on through, the server, so
// they never enter the chat store.
//
// A new query drops what was loaded and asks again; an answer to an older query
// is dropped. When chats moved (`rosterGeneration` bumps on every roster refresh,
// which `chats.moved` and a reconnect both cause) the same number of rows is
// asked for again and swapped in whole, so a long list does not jump.
import React from 'react';
import { canonicalQuery, errorCopy, whenReached, type ChatQuery } from '@patch/wire';
import { api } from '../api/rest';
import { mergeListRow, useChatStore } from '../stores/chatStore';
import type { ChatRow } from '../stores/types';
import { useUiStore } from '../stores/uiStore';
import { toChatListRow } from './chatListRow';

export const QUERY_PAGE_SIZE = 50;

/** A row as the screen draws it, with the times a heading groups by. */
export interface QueryRow {
  chat: ChatRow;
  archivedAt?: number;
  deletedAt?: number;
  createdAt?: number;
}

export interface ChatQueryState {
  rows: QueryRow[];
  /** How many chats the query matches; `null` until the first answer. */
  total: number | null;
  loadMore(): void;
}

interface Loaded {
  rows: QueryRow[];
  total: number | null;
  next: string | null;
}
const NONE: Loaded = { rows: [], total: null, next: null };

/** `pages` pages from the start, or fewer if the query runs out. */
async function fetchFromStart(query: ChatQuery, pages: number): Promise<Loaded> {
  let loaded: Loaded = NONE;
  for (let i = 0; i < pages && (i === 0 || loaded.next !== null); i++) {
    loaded = await fetchPage(query, loaded, loaded.next);
  }
  return loaded;
}

async function fetchPage(query: ChatQuery, from: Loaded, cursor: string | null): Promise<Loaded> {
  const page = await api.queryChats({
    query,
    limit: QUERY_PAGE_SIZE,
    ...(cursor === null ? {} : { cursor }),
  });
  const rows = page.chats.map(
    (c): QueryRow => ({
      chat: mergeListRow(undefined, toChatListRow(c)),
      ...(c.archivedAt !== undefined ? { archivedAt: c.archivedAt } : {}),
      ...(c.deletedAt !== undefined ? { deletedAt: c.deletedAt } : {}),
      ...(c.createdAt !== undefined ? { createdAt: c.createdAt } : {}),
    }),
  );
  return { rows: [...from.rows, ...rows], total: page.total, next: page.nextCursor };
}

export function useChatQuery(query: ChatQuery): ChatQueryState {
  const key = canonicalQuery(query);
  const generation = useChatStore((s) => s.rosterGeneration);
  const [loaded, setLoaded] = React.useState<Loaded>(NONE);
  const held = React.useRef(loaded);
  held.current = loaded;
  // Answers of an earlier epoch (another query, a refetch, an unmounted screen) are dropped.
  const epoch = React.useRef(0);
  const busy = React.useRef(false);
  const queryRef = React.useRef(query);
  queryRef.current = query;

  const run = React.useCallback((work: () => Promise<Loaded>) => {
    const mine = ++epoch.current;
    busy.current = true;
    whenReached(work).then(
      (next) => {
        if (mine !== epoch.current) return;
        busy.current = false;
        setLoaded(next);
      },
      (e: Error) => {
        if (mine !== epoch.current) return;
        busy.current = false;
        useUiStore.getState().pushError(errorCopy.title('loadChatsFailed'), { detail: e });
      },
    );
  }, []);

  const lastKey = React.useRef<string | null>(null);
  React.useEffect(() => {
    const sameQuery = lastKey.current === key;
    lastKey.current = key;
    const pages = sameQuery ? Math.ceil(held.current.rows.length / QUERY_PAGE_SIZE) : 1;
    if (!sameQuery) setLoaded(NONE);
    run(() => fetchFromStart(queryRef.current, Math.max(pages, 1)));
    return () => void epoch.current++;
  }, [key, generation, run]);

  const loadMore = React.useCallback(() => {
    const { next } = held.current;
    if (busy.current || next === null) return;
    run(() => fetchPage(queryRef.current, held.current, next));
  }, [run]);

  return { rows: loaded.rows, total: loaded.total, loadMore };
}
