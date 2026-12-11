// The server's `chats.moved` hint (spec/04 § Section change hints): chats moved
// between sections, by any route. It carries no rows, so everything that shows
// a section list or count listens here and asks again.
import { useEffect, useRef } from 'react';
import { usePresenceStore } from '../stores/presenceStore.js';

const listeners = new Set<() => void>();

export function announceChatsMoved(): void {
  for (const l of [...listeners]) l();
}

/**
 * Run `refetch` when chats moved, and when the connection comes back, since a
 * hint sent while this surface was away is gone.
 */
export function useRefetchOnChatsMoved(refetch: () => void): void {
  const latest = useRef(refetch);
  latest.current = refetch;
  useEffect(() => {
    const run = (): void => latest.current();
    listeners.add(run);
    let was = usePresenceStore.getState().connection;
    const unsub = usePresenceStore.subscribe((s) => {
      if (s.connection === was) return;
      was = s.connection;
      if (was === 'connected') run();
    });
    return () => {
      listeners.delete(run);
      unsub();
    };
  }, []);
}
