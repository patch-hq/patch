// A lifecycle screen's chats, a page at a time (spec/15 ## Lifecycle screens).
// The cold-start roster leaves hidden, archived, deleted and automation chats out
// because each is unbounded (a real account holds thousands), so the screen pages
// its own list: the first page when it opens, the next only when the list is
// scrolled near its end. The work done is bounded by the pages the user has
// scrolled through, whatever the account holds.
//
// Each page is merged into the chat store, so its rows behave like any other (swipe
// tray, long-press sheet, live `chat.state`); the list itself is the ids the server
// gave, in its order, less any chat that has since moved elsewhere. A roster
// `hydrate` replaces the store and drops the merged rows, so the first page is
// fetched again on every `rosterGeneration` bump.
//
// NO FALLBACK: a failed fetch raises a toast and the list shows what it holds.

import React from 'react';
import { errorCopy } from '@patch/wire';
import { api } from '../api/rest';
import { useChatStore } from '../stores/chatStore';
import { useRosterVersion } from '../stores/rosterIndex';
import { useUiStore } from '../stores/uiStore';
import { toChatListRow } from './chatListRow';
import type { LIFECYCLE_SCREENS } from './lifecycleScreens';

const PAGE_SIZE = 30;

type Paged = NonNullable<(typeof LIFECYCLE_SCREENS)[keyof typeof LIFECYCLE_SCREENS]['paged']>;

/** Where the next page starts, or `null` when nothing is left. A page that says nothing about a next one is an error, never "start again from the top". */
function nextPageCursor(r: { nextCursor?: string | null }): string | null {
  if (typeof r.nextCursor === 'string') return r.nextCursor;
  if (r.nextCursor === null) return null;
  throw new Error('the server said nothing about a next page');
}

export function usePagedChats({ filter, holds }: Paged): {
  ids: string[];
  /** The first page has landed. */
  loaded: boolean;
  loadMore: () => void;
} {
  const generation = useChatStore((s) => s.rosterGeneration);
  const structure = useRosterVersion();
  // Answers of an earlier epoch (an earlier generation, or an unmounted screen) are dropped.
  const epoch = React.useRef(0);
  const busy = React.useRef(false);
  const [paged, setPaged] = React.useState<{ ids: string[]; next: string | null } | null>(null);

  const fetchPage = React.useCallback(
    (cursor: string | undefined) => {
      const mine = epoch.current;
      busy.current = true;
      api
        .listChatsPage(filter, { limit: PAGE_SIZE, ...(cursor === undefined ? {} : { cursor }) })
        .then((r) => {
          if (mine !== epoch.current) return;
          busy.current = false;
          const next = nextPageCursor(r);
          useChatStore.getState().mergeRows(r.chats.map(toChatListRow));
          const got = r.chats.map((c) => c.chatId);
          setPaged((was) => ({
            ids: cursor === undefined ? got : [...(was?.ids ?? []), ...got],
            next,
          }));
        })
        .catch((e: Error) => {
          if (mine !== epoch.current) return;
          busy.current = false;
          useUiStore
            .getState()
            .pushError(errorCopy.title('loadChatsFailed'), { detail: e.message });
        });
    },
    [filter],
  );

  React.useEffect(() => {
    epoch.current++;
    setPaged(null);
    fetchPage(undefined);
    return () => void epoch.current++;
  }, [generation, fetchPage]);

  const loadMore = React.useCallback(() => {
    if (busy.current || paged === null || paged.next === null) return;
    fetchPage(paged.next);
  }, [paged, fetchPage]);

  // `structure` moves when a chat changes section, which is when a loaded row can stop belonging.
  const ids = React.useMemo(() => {
    const chats = useChatStore.getState().chats;
    return (paged?.ids ?? []).filter((id) => chats[id] !== undefined && holds(chats[id]!));
  }, [paged, structure, holds]);

  return { ids, loaded: paged !== null, loadMore };
}
