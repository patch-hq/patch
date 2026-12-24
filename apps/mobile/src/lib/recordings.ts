// Which recordings are this phone's to keep: its storage, and the account they belong to.

import { loadAccountId } from './credential';
import { recordingStore } from './recordingStore';

export const recordings = {
  store: recordingStore,
  /** Throws when the phone is not paired: nothing can be dictated then, so nothing is kept for nobody. */
  accountId(): string {
    const id = loadAccountId();
    if (id === null) throw new Error('recordings: this phone is not paired');
    return id;
  },
};
