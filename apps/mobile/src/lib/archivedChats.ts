// The Archived and Hidden sections' rows (spec/15 ## Chats tab §§5, 7). The
// cold-start roster excludes archived and hidden chats — both are unbounded (a
// real account holds thousands of hidden ones) — so each section fetches its own
// list (`GET /api/chats?archived=only`, `?hidden=only`) when it is needed: when
// the section opens, or when a search starts. ONE mechanism pages both, like the
// web sidebar (spec/14 § Sidebar item 6): a page when the section opens, the next
// only when the list is scrolled near its end. The rows are merged into the chat
// store so they behave like any other row (swipe tray, long-press sheet,
// unarchive, Show), and are kept live from there by `chat.state`. Nothing here
// ever pulls a whole section: the work the Chats tab does is bounded by the pages
// the user has scrolled through, whatever the account holds.
//
// A roster `hydrate` replaces the whole store and drops the merged rows, so the
// first page is fetched again on every `rosterGeneration` bump while the list is
// wanted.
//
// NO FALLBACK: a failed fetch raises a toast; the section shows what the store
// already holds and says nothing it does not know.

import React from 'react';
import { api, type ChatListEntry } from '../api/rest';
import { useChatStore } from '../stores/chatStore';
import { useUiStore } from '../stores/uiStore';
import { toChatListRow } from './chatListRow';
import { errorCopy } from '@patch/wire';

export const SECTION_PAGE_SIZE = 30;

type Page = { chats: ChatListEntry[]; nextCursor?: string | null };
type FetchPage = (opts: { limit: number; cursor?: string }) => Promise<Page>;

/**
 * Where the next page starts, from a page's answer, or `null` when nothing is
 * left. A page that says nothing about a next one is an error, never "start
 * again from the top".
 */
export function nextPageCursor(r: { nextCursor?: string | null }): string | null {
  if (typeof r.nextCursor === 'string') return r.nextCursor;
  if (r.nextCursor === null) return null;
  throw new Error('the server said nothing about a next page');
}

function usePagedSection(
  wanted: boolean,
  fetchPage: FetchPage,
  what: string,
): { loadMore: () => void } {
  const generation = useChatStore((s) => s.rosterGeneration);
  // undefined = first page not requested; null = nothing left; otherwise the cursor of the next page.
  const nextRef = React.useRef<string | null | undefined>(undefined);
  const loadingRef = React.useRef(false);
  const liveRef = React.useRef(false);

  const load = React.useCallback(
    (cursor: string | undefined) => {
      if (loadingRef.current) return;
      loadingRef.current = true;
      fetchPage({ limit: SECTION_PAGE_SIZE, ...(cursor === undefined ? {} : { cursor }) })
        .then((r) => {
          loadingRef.current = false;
          if (!liveRef.current) return;
          useChatStore.getState().mergeRows(r.chats.map(toChatListRow));
          nextRef.current = nextPageCursor(r);
        })
        .catch((e: Error) => {
          loadingRef.current = false;
          if (!liveRef.current) return;
          useUiStore
            .getState()
            .pushError(errorCopy.title('loadChatsFailed'), { detail: e.message });
        });
    },
    [fetchPage, what],
  );

  React.useEffect(() => {
    if (!wanted) return;
    liveRef.current = true;
    nextRef.current = undefined;
    loadingRef.current = false;
    load(undefined);
    return () => {
      liveRef.current = false;
    };
  }, [wanted, generation, load]);

  const loadMore = React.useCallback(() => {
    const next = nextRef.current;
    if (next === null || next === undefined) return;
    load(next);
  }, [load]);

  return { loadMore };
}

export function useArchivedChats(wanted: boolean): { loadMore: () => void } {
  return usePagedSection(wanted, api.listArchivedChats, 'archived');
}

export function useHiddenChats(wanted: boolean): { loadMore: () => void } {
  return usePagedSection(wanted, api.listHiddenChats, 'hidden');
}
