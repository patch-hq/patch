import { useEffect } from 'react';
import { useBatchStore } from '../stores/batchStore.js';

/** How often (ms) the watcher polls the server for the live batch state. */
export const BATCH_POLL_MS = 10_000;

/** A poll failure is transient (a network blip, a cold-start race) and the next tick retries it. */
function refreshQuietly(): void {
  void useBatchStore
    .getState()
    .refresh()
    .catch(() => undefined);
}

/** Mount the batch watcher: fetch on mount, then poll on a steady interval so the count and the batch view stay live. */
export function useBatchWatcher(): void {
  useEffect(() => {
    refreshQuietly();
    const id = setInterval(refreshQuietly, BATCH_POLL_MS);
    return () => clearInterval(id);
  }, []);
}
