// Owns the hosts, their accounts, and the connection state the presence store reports.

import { hostsCopy } from '../copy/copies.js';
import type { HostAccountEvent } from '@patch/wire';
import type { Connection } from '../connection/connection.js';
import { linkProven, linkSuspect } from '../rest/hold.js';
import { createSignal } from '../connection/signal.js';
import { networkChanged, usePresenceStore, type HostAccount } from '../stores/presenceStore.js';

/** Hosts read as last known (from the device copy) until the server greets this device. */
export function restoreHostsFromCopy(): void {
  const known = hostsCopy().use.getState().value;
  if (known) usePresenceStore.getState().setHosts(known);
}

/** A host went from away to online while this surface was connected. The greeting's replay of hosts already online is not one. */
export const hostReturned = createSignal<string>();
export const hostLost = createSignal<string>();
/** A host reported an account; `previous` is what the store held for that (host, backend) pair. */
export const hostAccountChanged = createSignal<{
  previous: HostAccount | undefined;
  report: HostAccountEvent;
}>();
/** One backend's credential on one host is missing; the host itself stays online. */
export const hostUnauthenticated = createSignal<{ hostId: string; reason: string }>();

const presence = () => usePresenceStore.getState();

export function registerPresenceEvents(conn: Connection): void {
  conn.listen(linkSuspect, () => conn.suspect());
  conn.listen(networkChanged, () => conn.routeChanged());
  conn.onLink({
    link: ({ state, updating, dialFailed }) =>
      presence().setConnection(state, { updating, dialFailed }),
    opened: (url) => presence().noteWsOpen(url),
    closed: (info) => presence().noteWsClose(info),
    retryAt: (at) => presence().setNextRetryAt(at),
    proven: () => linkProven.emit(),
    // The greeting carries every registered host with its presence and cached reports, asleep ones included.
    authenticated: (ok) => {
      presence().noteGreeted();
      presence().setIdentity(ok.accountId, ok.surfaceId);
      presence().setServerProtocol(ok.protocol);
      presence().setHosts(ok.hosts);
      hostsCopy().set(ok.hosts);
    },
  });

  conn.own('host.online', (event) => {
    const wasOnline = presence().hosts[event.hostId]?.online === true;
    presence().setHostOnline(event.hostId, true);
    if (!wasOnline) hostReturned.emit(event.hostId);
  });
  conn.own('host.offline', (event) => {
    presence().setHostOnline(event.hostId, false, event.reason);
    hostLost.emit(event.hostId);
  });
  conn.own('host.host', (event) => presence().setHostReport(event));
  conn.own('host.removed', (event) => presence().removeHost(event.hostId));

  conn.own('host.unauthenticated', (event) => {
    presence().setHostAccount({
      type: 'host.account',
      hostId: event.hostId,
      backendId: event.backendId,
      connected: false,
      accountEmail: null,
    });
    hostUnauthenticated.emit({ hostId: event.hostId, reason: event.reason });
  });
  conn.own('host.account', (event) => {
    const previous = presence().hosts[event.hostId]?.accounts[event.backendId];
    presence().setHostAccount(event);
    hostAccountChanged.emit({ previous, report: event });
  });
}
