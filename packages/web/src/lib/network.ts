import { usePresenceStore } from '@patch/client';
import { getDesktopBridge } from './desktopBridge.js';

/**
 * Keeps the presence store's `hasInternet` as the browser reports it (the first reading is a state, not a change), and says so whenever the route to the
 * server may have changed: the browser's network events, and the desktop machine waking or unlocking.
 */
export function watchInternet(): void {
  const { setHasInternet } = usePresenceStore.getState();
  const report = (): void => setHasInternet(navigator.onLine);
  usePresenceStore.setState({ hasInternet: navigator.onLine });
  window.addEventListener('online', report);
  window.addEventListener('offline', report);
  (navigator as Navigator & { connection?: EventTarget }).connection?.addEventListener(
    'change',
    report,
  );
  getDesktopBridge()?.onSystemAwayChange?.(report);
}
