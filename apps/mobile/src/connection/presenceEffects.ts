// What the phone does with the hosts' facts beyond the presence store.

import { hostUnauthenticated, type Connection } from '@patch/client';
import { errorCopy } from '@patch/wire';
import { useFolderStore } from '../stores/folderStore';
import { useUiStore } from '../stores/uiStore';

export function registerPresenceEffects(conn: Connection): void {
  const setFolders = (event: { hostId: string; roots: string[]; recent: string[] }): void =>
    useFolderStore
      .getState()
      .setHostFolders({ hostId: event.hostId, roots: event.roots, recent: event.recent });
  conn.own('folders.list', setFolders);
  conn.own('folders.updated', setFolders);

  conn.listen(hostUnauthenticated, ({ reason }) =>
    useUiStore.getState().pushError(errorCopy.title('notSignedIn'), { detail: reason }),
  );
}
