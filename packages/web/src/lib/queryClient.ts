import { QueryClient } from '@tanstack/react-query';

/** Whether a read can go is the link's to say, in the request layer; the browser's online flag must not pause one. */
export const createQueryClient = (): QueryClient =>
  new QueryClient({
    defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false, networkMode: 'always' } },
  });
