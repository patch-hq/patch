import { useCallback, useEffect, useState } from 'react';
import type { ChatSearchFilter, ChatSearchResponse, SortOrder } from '@patch/wire';
import { searchFailedText } from '@patch/client';
import { api } from '../../api/rest.js';

/** How long typing has to pause before the query is sent. */
export const SEARCH_DEBOUNCE_MS = 250;

export interface ChatSearchState {
  /** The latest answer received; kept while the next one loads. */
  response: ChatSearchResponse | null;
  /** The newest request has not answered yet, so `response` may be for an older one. */
  loading: boolean;
  /** Set when the newest request failed. */
  error: string | null;
  /** Ask again, dropping the request that is out. */
  retry(): void;
}

interface Answer {
  query: string;
  exclude: readonly ChatSearchFilter[];
  sort: SortOrder;
  error: string | null;
}

/**
 * Search every chat for `query` with the `exclude`d groups left out,
 * in `sort` order. Each change aborts the request before it, so only the newest
 * request can answer. `exclude` and `sort` must keep their identity until they
 * change (the store's do).
 */
export function useChatSearch(
  query: string,
  exclude: readonly ChatSearchFilter[],
  sort: SortOrder,
): ChatSearchState {
  const [response, setResponse] = useState<ChatSearchResponse | null>(null);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      api.searchChats(query, { exclude, sort, signal: ctrl.signal }).then(
        (r) => {
          if (ctrl.signal.aborted) return;
          setResponse(r);
          setAnswer({ query, exclude, sort, error: null });
        },
        () => {
          if (ctrl.signal.aborted) return;
          setAnswer({ query, exclude, sort, error: searchFailedText() });
        },
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [query, exclude, sort, attempt]);

  const current =
    answer?.query === query && answer.exclude === exclude && answer.sort === sort ? answer : null;
  const retry = useCallback(() => {
    setAnswer(null);
    setAttempt((n) => n + 1);
  }, []);
  return { response, loading: current === null, error: current?.error ?? null, retry };
}
