import { QueryClient } from '@tanstack/react-query';
import { linkOf, usePresenceStore } from '@patch/client';

/**
 * Whether a read can go is the link's to say, in the request layer; the browser's online flag must not pause one.
 * A read that was refused while the link was down is asked once more when the link is back, so a screen that
 * waited for the link fills in by itself.
 */
export function createQueryClient(): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false, networkMode: 'always' } },
  });
  usePresenceStore.subscribe((now, before) => {
    if (linkOf(now.connection) !== 'up' || linkOf(before.connection) === 'up') return;
    void client.refetchQueries({
      type: 'active',
      predicate: (q) => q.state.status === 'error',
    });
  });
  return client;
}
