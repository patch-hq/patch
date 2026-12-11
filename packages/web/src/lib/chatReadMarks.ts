// Setting the account's read mark (spec/14 § Mark-as-read). The server owns the mark and sends
// the result back as each chat's `chat.state`, so nothing here touches the store.

import { errorCopy } from '@patch/wire';
import { api } from '../api/rest.js';
import { useUiStore } from '../stores/uiStore.js';

/** Resolves true when the server took the call; a failure is shown, never swallowed. */
export async function setChatsRead(ids: string[], read: boolean): Promise<boolean> {
  try {
    await (read ? api.readChats(ids) : api.unreadChats(ids));
    return true;
  } catch (err) {
    useUiStore.getState().pushError(errorCopy.failed(read ? 'mark read' : 'mark unread'), {
      detail: (err as Error).message,
    });
    return false;
  }
}
