import { configureConnection, Connection, NEVER_SENT_TO_SURFACES } from '@patch/client';
import { HistoryLedger } from '@patch/wire';
import { registerAccountEvents } from './accountEvents.js';
import { registerCallEvents } from './callEvents.js';
import { registerChatEvents } from './chatEvents.js';
import { registerDeliveryEvents } from './deliveryEvents.js';
import { registerDraftEvents } from './draftEvents.js';
import { registerHostToolEvents } from './hostToolEvents.js';
import { registerPermissionEvents } from './permissionEvents.js';
import { registerPresenceEvents } from './presenceEvents.js';
import { registerPresenceReports } from './presenceReports.js';
import { registerUpdateEvents } from './updateEvents.js';
import { ignoredByWeb } from './ignored.js';
import { webConnectionPlatform } from './platform.js';

/** The web surface's connection, with every feature that owns an event registered on it. */
export function createWebConnection(): Connection {
  configureConnection(webConnectionPlatform);
  const conn = new Connection({ ledger: new HistoryLedger(), readsHistory: true });
  registerPresenceEvents(conn);
  registerChatEvents(conn);
  registerPermissionEvents(conn);
  registerDeliveryEvents(conn);
  registerAccountEvents(conn);
  registerDraftEvents(conn);
  registerHostToolEvents(conn);
  registerCallEvents(conn);
  registerUpdateEvents(conn);
  registerPresenceReports(conn);
  conn.ignore(ignoredByWeb);
  conn.ignore(NEVER_SENT_TO_SURFACES);
  return conn;
}
