import {
  configureConnection,
  Connection,
  NEVER_SENT_TO_SURFACES,
  registerBrowserEvents,
  registerDelivery,
  registerDraftEvents,
  registerPresenceEvents,
  registerFileEvents,
  registerTaskEvents,
  restoreNav,
  restoreTabs,
  registerReportEvents,
  registerViewPositionEvents,
  registerListViewEvents,
  registerServerMoveEvents,
} from '@patch/client';
import { HistoryLedger } from '@patch/wire';
import { appProfile } from '../lib/appProfile';
import { watchInternet } from '../lib/network';
import { heldSpan } from '../lib/transcriptCache';
import { registerAccountEvents } from './accountEvents';
import { registerCallEvents } from './callEvents';
import { registerChatEvents, registerPhoneFollow } from './chatEvents';
import { registerHostToolEvents } from './hostToolEvents';
import { ignoredByPhone } from './ignored';
import { mobileConnectionPlatform } from './platform';
import { registerPhoneReports } from './phoneReports';
import { registerPresenceEffects } from './presenceEffects';

/** The phone's connection, with every feature that owns an event registered on it. An app built on it (Patch Voice) differs only in what it follows and whether it reads history (its `AppProfile`). */
export function createMobileConnection(): Connection {
  configureConnection(mobileConnectionPlatform);
  restoreNav();
  restoreTabs();
  const profile = appProfile();
  const conn = new Connection({
    ledger: new HistoryLedger({ seed: heldSpan }),
    readsHistory: profile.readsHistory,
  });
  watchInternet();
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
  registerServerMoveEvents(conn);
  registerBrowserEvents(conn);
  registerDraftEvents(conn);
  registerHostToolEvents(conn);
  registerCallEvents(conn);
  registerPhoneReports(conn);
  if (profile.follow) profile.follow(conn);
  else registerPhoneFollow(conn);
  conn.ignore(ignoredByPhone);
  conn.ignore(NEVER_SENT_TO_SURFACES);
  return conn;
}
