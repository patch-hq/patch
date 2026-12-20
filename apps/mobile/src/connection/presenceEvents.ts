// Owns the hosts, their accounts and folders, and the connection state the presence store reports.

import { createSignal, type Connection } from '@patch/client';
import { errorCopy } from '@patch/wire';
import { useFolderStore } from '../stores/folderStore';
import { usePresenceStore } from '../stores/presenceStore';
import { useUiStore } from '../stores/uiStore';

/** A host went from away to online while this phone was connected. The greeting's replay of hosts already online is not one. */
export const hostReturned = createSignal<string>();

const presence = () => usePresenceStore.getState();

export function registerPresenceEvents(conn: Connection): void {
  // The WS is the only channel that carries host presence: once it is down the host's state is unknown, and the
  // daemon-offline banner must not linger on top of the reconnecting one.
  const forget = (): void => presence().setHost('unknown');
  conn.onLink({
    state: (state) => {
      presence().setConnection(state);
      if (state !== 'connected') forget();
    },
    opened: (url) => presence().noteWsOpen(url),
    closed: (info) => presence().noteWsClose(info),
    restarting: (restart) => presence().setRestarting(restart),
    // The greeting carries every registered host with its presence and cached reports, asleep ones included.
    authenticated: (ok) => {
      presence().setIdentity(ok.accountId, ok.surfaceId);
      presence().setHosts(ok.hosts);
    },
    stopped: forget,
  });

  conn.own('host.online', (event) => {
    const wasOnline = presence().hosts[event.hostId]?.online === true;
    presence().setHostOnline(event.hostId, true);
    if (!wasOnline) hostReturned.emit(event.hostId);
  });
  // Terminals are told nothing while the host is away: a PTY session's shell outlives a restart (spec/02 § PTY sessions).
  conn.own('host.offline', (event) => presence().setHostOnline(event.hostId, false, event.reason));
  conn.own('host.host', (event) => presence().setHostReport(event));
  // The host was removed by any surface; one that missed this learns it from the next `auth.ok`.
  conn.own('host.removed', (event) => presence().removeHost(event.hostId));
  conn.own('folders.list', (event) =>
    useFolderStore
      .getState()
      .setHostFolders({ hostId: event.hostId, roots: event.roots, recent: event.recent }),
  );
  conn.own('folders.updated', (event) =>
    useFolderStore
      .getState()
      .setHostFolders({ hostId: event.hostId, roots: event.roots, recent: event.recent }),
  );

  // One backend's credential on one host is missing: the host stays online, so it is not a presence fact.
  conn.own('host.unauthenticated', (event) => {
    presence().setHostAccount({
      type: 'host.account',
      hostId: event.hostId,
      backendId: event.backendId,
      connected: false,
      accountEmail: null,
    });
    useUiStore.getState().pushError(errorCopy.title('notSignedIn'), { detail: event.reason });
  });
  // Stored against the (host, backend) pair it names: flattening it let one logged-out host make every host look logged out.
  conn.own('host.account', (event) => presence().setHostAccount(event));
}
