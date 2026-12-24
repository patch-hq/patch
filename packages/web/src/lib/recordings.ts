// Which recordings are this browser's to keep: its storage, and the account they belong to.

import { usePresenceStore } from '@patch/client';
import { recordingStore } from './recordingStore.js';

export const recordings = {
  store: recordingStore,
  /** Throws before the account is known: the server greets a surface before anything can be dictated. */
  accountId(): string {
    const id = usePresenceStore.getState().accountId;
    if (id === null) throw new Error('recordings: the account is not known yet');
    return id;
  },
};
