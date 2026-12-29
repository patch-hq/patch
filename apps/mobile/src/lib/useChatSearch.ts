// The request behind the Chats-tab search (spec/03 § Chat search): one page of
// hits for the settled query, the groups left out and the order. Typing is debounced;
// a newer query, exclude set or order aborts the one in flight, so only the latest
// answer lands. The previous answer stays in `response` until the next arrives.

import React from 'react';
import type { ChatSearchFilter, ChatSearchResponse, SortOrder } from '@patch/wire';
import { api } from '../api/rest';
import { searchFailedText, searchableQuery } from '@patch/client';

const DEBOUNCE_MS = 300;

export interface ChatSearch {
  response: ChatSearchResponse | null;
  /** The current query, exclude set and order have not been answered yet. */
  pending: boolean;
  error: string | null;
  /** Ask again, dropping the request that is out. */
  retry: () => void;
}

export function useChatSearch(
  rawQuery: string,
  exclude: readonly ChatSearchFilter[],
  sort: SortOrder,
): ChatSearch {
  const query = searchableQuery(rawQuery);
  const optionsKey = `${exclude.join(',')}\n${sort.by}\n${sort.dir}`;
  const wanted = query === null ? null : `${query}\n${optionsKey}`;

  const [settled, setSettled] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (query === null) return setSettled(null);
    const timer = setTimeout(() => setSettled(query), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  const [response, setResponse] = React.useState<ChatSearchResponse | null>(null);
  const [done, setDone] = React.useState<{ key: string; error: string | null } | null>(null);
  const [attempt, setAttempt] = React.useState(0);
  React.useEffect(() => {
    if (settled === null) return;
    const key = `${settled}\n${optionsKey}`;
    const ctrl = new AbortController();
    api.searchChats(settled, { exclude, sort, signal: ctrl.signal }).then(
      (r) => {
        if (ctrl.signal.aborted) return;
        setResponse(r);
        setDone({ key, error: null });
      },
      () => {
        if (ctrl.signal.aborted) return;
        setDone({ key, error: searchFailedText() });
      },
    );
    return () => ctrl.abort();
  }, [settled, exclude, sort, optionsKey, attempt]);

  const current = done !== null && done.key === wanted;
  const retry = React.useCallback(() => {
    setDone(null);
    setAttempt((n) => n + 1);
  }, []);
  return { response, pending: !current, error: current ? done.error : null, retry };
}
