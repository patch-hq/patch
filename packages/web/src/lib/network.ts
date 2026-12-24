import { linkSuspect, usePresenceStore } from '@patch/client';
import { getDesktopBridge } from './desktopBridge.js';

type Connection = EventTarget & { type?: string };

/**
 * Keeps the presence store's `hasInternet` as the browser reports it, with the kind of network where the browser
 * names it, so that a change of route redials. A desktop machine waking or unlocking only doubts the link.
 */
export function watchInternet(): void {
  const connection = (): Connection | undefined =>
    (navigator as Navigator & { connection?: Connection }).connection;
  const report = (): void =>
    usePresenceStore.getState().setHasInternet(navigator.onLine, connection()?.type);
  report();
  window.addEventListener('online', report);
  window.addEventListener('offline', report);
  connection()?.addEventListener('change', report);
  getDesktopBridge()?.onSystemAwayChange?.(() => linkSuspect.emit());
}
