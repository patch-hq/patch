import { useLoadView, type LoadView } from '@patch/client';

/** What react-query tells of a read: its value, an ask in flight, why it failed, and asking again. */
interface ReadFacts {
  data: unknown;
  /** Absent for a read that cannot say: nothing yet and no refusal then counts as asking. */
  isFetching?: boolean;
  error: Error | null;
  refetch(): Promise<unknown>;
}

/** What a screen draws for a query with nothing to show yet, the same four states as every other fetch (spec/12 § Loading). */
export function useQueryView(q: ReadFacts): { view: LoadView; retry(): void } {
  const view = useLoadView({
    hasValue: q.data !== undefined,
    pending: q.isFetching ?? q.error === null,
    error: q.error?.message ?? null,
  });
  return { view, retry: () => void q.refetch() };
}
