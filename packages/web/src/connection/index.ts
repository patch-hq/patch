import {
  configureConnection,
  Connection,
  NEVER_SENT_TO_SURFACES,
  registerBrowserEvents,
  registerDelivery,
  registerDraftEvents,
  registerPresenceEvents,
  registerFileEvents,
  restoreNav,
  registerTaskEvents,
  registerReportEvents,
  registerViewPositionEvents,
  registerListViewEvents,
  usePresenceStore,
} from '@patch/client';
import { HistoryLedger } from '@patch/wire';
import { registerAccountEvents } from './accountEvents.js';
import { registerCallEvents } from './callEvents.js';
import { registerChatEvents } from './chatEvents.js';
import { registerHostToolEvents } from './hostToolEvents.js';
import { registerPresenceEffects } from './presenceEffects.js';
import { registerPresenceReports } from './presenceReports.js';
import { registerUpdateEvents } from './updateEvents.js';
import { ignoredByWeb } from './ignored.js';
import { webConnectionPlatform } from './platform.js';

/** The web surface's connection, with every feature that owns an event registered on it. */
export function createWebConnection(): Connection {
  configureConnection(webConnectionPlatform);
  restoreNav();
  const conn = new Connection({ ledger: new HistoryLedger(), readsHistory: true });
  usePresenceStore.getState().setHasInternet(navigator.onLine);
  window.addEventListener('online', () => usePresenceStore.getState().setHasInternet(true));
  window.addEventListener('offline', () => usePresenceStore.getState().setHasInternet(false));
  registerPresenceEvents(conn);
  registerPresenceEffects(conn);
  registerChatEvents(conn);
  registerDelivery(conn);
  registerAccountEvents(conn);
  registerFileEvents(conn);
  registerTaskEvents(conn);
  registerReportEvents(conn);
  registerViewPositionEvents(conn);
  registerListViewEvents(conn);
  registerBrowserEvents(conn);
  registerDraftEvents(conn);
  registerHostToolEvents(conn);
  registerCallEvents(conn);
  registerUpdateEvents(conn);
  registerPresenceReports(conn);
  conn.ignore(ignoredByWeb);
  conn.ignore(NEVER_SENT_TO_SURFACES);
  return conn;
}
