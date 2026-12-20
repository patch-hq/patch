// Owns the hosts, their accounts and folders, and the connection state the presence store reports.

import { createSignal, type Connection } from '@patch/client';
import { providerDescriptor, providerForBackendId } from '@patch/wire';
import { getDesktopBridge } from '../lib/desktopBridge.js';
import { takeSignInConfirm } from '../lib/signInConfirm.js';
import { usePresenceStore } from '../stores/presenceStore.js';

/** A host went from away to online while this surface was connected. The greeting's replay of hosts already online is not one. */
export const hostReturned = createSignal<string>();
export const hostLost = createSignal<string>();

const presence = () => usePresenceStore.getState();

type AccountFacts = {
  connected?: boolean;
  accounts?: Array<{ id: string; kind?: string; connected: boolean }>;
};

const accountFingerprint = (account: AccountFacts | undefined): string =>
  JSON.stringify([account?.connected, account?.accounts?.map((a) => [a.id, a.kind, a.connected])]);

export function registerPresenceEvents(conn: Connection): void {
  conn.onLink({
    state: (state) => presence().setConnection(state),
    opened: (url) => presence().noteWsOpen(url),
    closed: (info) => presence().noteWsClose(info),
    restarting: (restart) => presence().setRestarting(restart),
    retryAt: (at) => presence().setNextRetryAt(at),
    // The greeting carries every registered host with its presence and cached reports, asleep ones included.
    authenticated: (ok) => {
      presence().setIdentity(ok.accountId, ok.surfaceId);
      presence().setHosts(ok.hosts);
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
  conn.own('folders.list', (event) =>
    presence().setHostFolders(event.hostId, event.roots, event.recent),
  );
  conn.own('folders.updated', (event) =>
    presence().setHostFolders(event.hostId, event.roots, event.recent),
  );

  // One backend's credential on one host is missing: it is authoritative for that pair only.
  conn.own('host.unauthenticated', (event) =>
    presence().setHostAccount({
      type: 'host.account',
      hostId: event.hostId,
      backendId: event.backendId,
      connected: false,
      accountEmail: null,
    }),
  );

  conn.own('host.account', (event) => {
    const previous = presence().hosts[event.hostId]?.accounts[event.backendId];
    // Models are re-read when the accounts change; loaded on demand so the REST client stays out of the chat store's imports.
    if (accountFingerprint(previous) !== accountFingerprint(event))
      void import('../lib/models.js').then((m) => m.refreshModelsForHost(event.hostId));
    presence().setHostAccount(event);
    // A sign-in this app started finishes in the user's browser: confirm it with a toast. A restarting host also goes from signed-out to signed-in, which says nothing.
    if (
      previous !== undefined &&
      previous.connected !== true &&
      event.connected === true &&
      takeSignInConfirm()
    ) {
      getDesktopBridge()?.notify?.({
        title: 'Signed in',
        body: `${providerDescriptor(providerForBackendId(event.backendId)).label} is connected.`,
        kind: 'sign-in',
      });
    }
  });
}
