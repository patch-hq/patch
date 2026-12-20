// What the web surface does with the hosts' facts beyond the presence store.

import { hostAccountChanged, usePresenceStore, type Connection } from '@patch/client';
import { providerDescriptor, providerForBackendId } from '@patch/wire';
import { getDesktopBridge } from '../lib/desktopBridge.js';
import { takeSignInConfirm } from '../lib/signInConfirm.js';

type AccountFacts = {
  connected?: boolean;
  accounts?: Array<{ id: string; kind?: string; connected: boolean }>;
};

const accountFingerprint = (account: AccountFacts | undefined): string =>
  JSON.stringify([account?.connected, account?.accounts?.map((a) => [a.id, a.kind, a.connected])]);

export function registerPresenceEffects(conn: Connection): void {
  conn.own('folders.list', (event) =>
    usePresenceStore.getState().setHostFolders(event.hostId, event.roots, event.recent),
  );
  conn.own('folders.updated', (event) =>
    usePresenceStore.getState().setHostFolders(event.hostId, event.roots, event.recent),
  );

  conn.listen(hostAccountChanged, ({ previous, report }) => {
    // Models are re-read when the accounts change; loaded on demand so the REST client stays out of the chat store's imports.
    if (accountFingerprint(previous) !== accountFingerprint(report))
      void import('../lib/models.js').then((m) => m.refreshModelsForHost(report.hostId));
    // A sign-in this app started finishes in the user's browser: confirm it with a toast. A restarting host also goes from signed-out to signed-in, which says nothing.
    if (
      previous !== undefined &&
      previous.connected !== true &&
      report.connected === true &&
      takeSignInConfirm()
    ) {
      getDesktopBridge()?.notify?.({
        title: 'Signed in',
        body: `${providerDescriptor(providerForBackendId(report.backendId)).label} is connected.`,
        kind: 'sign-in',
      });
    }
  });
}
