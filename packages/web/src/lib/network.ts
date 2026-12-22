import { usePresenceStore } from '@patch/client';

/** Keeps the presence store's `hasInternet` as the browser reports it. */
export function watchInternet(): void {
  const { setHasInternet } = usePresenceStore.getState();
  const report = (): void => setHasInternet(navigator.onLine);
  report();
  window.addEventListener('online', report);
  window.addEventListener('offline', report);
}
