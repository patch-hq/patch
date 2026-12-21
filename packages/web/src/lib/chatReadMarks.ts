// Setting the account's read mark (spec/14 § Mark-as-read). The server owns the mark and sends
// the result back as each chat's `chat.state`; a read mark waiting to go shows from the outbox.

import { errorCopy } from '@patch/wire';
import { submitChange } from '@patch/client';
import { api } from '../api/rest.js';
import { useUiStore } from '../stores/uiStore.js';

/** Resolves true once the device holds the change (marking read) or the server took it (unread). */
export async function setChatsRead(ids: string[], read: boolean): Promise<boolean> {
  try {
    if (read) await Promise.all(ids.map((chatId) => submitChange('chat.read', { chatId })));
    else await api.unreadChats(ids);
    return true;
  } catch (err) {
    useUiStore.getState().pushError(errorCopy.failed(read ? 'mark read' : 'mark unread'), {
      detail: err as Error,
    });
    return false;
  }
}
