// The request behind the Chats-tab search (spec/03 § Chat search): one page of
// ranked hits for the settled query and the groups left out. Typing is debounced;
// a newer query or exclude set aborts the one in flight, so only the latest
// answer lands. The previous answer stays in `response` until the next arrives.

import React from 'react';
import type { ChatSearchFilter, ChatSearchResponse } from '@patch/wire';
import { api } from '../api/rest';
import { searchFailedText, searchableQuery } from '@patch/client';

const DEBOUNCE_MS = 300;

export interface ChatSearch {
  response: ChatSearchResponse | null;
  /** The current query and exclude set have not been answered yet. */
  pending: boolean;
  error: string | null;
  /** Ask again, dropping the request that is out. */
  retry: () => void;
}

export function useChatSearch(rawQuery: string, exclude: readonly ChatSearchFilter[]): ChatSearch {
  const query = searchableQuery(rawQuery);
  const excludeKey = exclude.join(',');
  const wanted = query === null ? null : `${query}\n${excludeKey}`;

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
    const key = `${settled}\n${excludeKey}`;
    const ctrl = new AbortController();
    api.searchChats(settled, { exclude, signal: ctrl.signal }).then(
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
  }, [settled, exclude, excludeKey, attempt]);

  const current = done !== null && done.key === wanted;
  const retry = React.useCallback(() => {
    setDone(null);
    setAttempt((n) => n + 1);
  }, []);
  return { response, pending: !current, error: current ? done.error : null, retry };
}
