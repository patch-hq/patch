import { useCallback, useEffect, useState } from 'react';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useLoadView, type LoadView } from '@patch/client';

/** What a read tells of itself: its value, an ask in flight and why it failed. */
interface ReadFacts {
  data: unknown;
  /** Absent for a read that cannot say: nothing yet and no refusal then counts as asking. */
  isFetching?: boolean;
  error: Error | null;
}

/**
 * Asks a query again, dropping an ask already out. A query's own `refetch` joins the ask that is out while there is
 * nothing to show, so on a stuck load it would do nothing.
 */
export function useAskAgain(): (queryKey: QueryKey) => void {
  const client = useQueryClient();
  return useCallback(
    (queryKey) =>
      void client
        .cancelQueries({ queryKey, exact: true })
        .then(() => client.refetchQueries({ queryKey, exact: true })),
    [client],
  );
}

/**
 * What a screen draws for a read with nothing to show yet, the same states as every other fetch (spec/12 § Loading).
 * `again` is the query's key, or how to replace the ask of a read that is not a query.
 */
export function useQueryView(
  q: ReadFacts,
  again: QueryKey | (() => unknown),
): { view: LoadView; retry(): void } {
  const askAgain = useAskAgain();
  const pending = q.isFetching ?? q.error === null;
  // Retry starts a new ask, so its first seconds are loading again.
  const [since, setSince] = useState<number | null>(null);
  useEffect(() => {
    if (!pending) setSince(null);
  }, [pending]);
  const view = useLoadView({
    hasValue: q.data !== undefined,
    pending,
    error: q.error?.message ?? null,
    since,
  });
  return {
    view,
    retry() {
      setSince(Date.now());
      if (typeof again === 'function') again();
      else askAgain(again);
    },
  };
}
