// Which recordings are this phone's to keep: its storage, and the account they belong to.

import { decodeSurfaceClaims } from './credential';
import { recordingStore } from './recordingStore';

export const recordings = {
  store: recordingStore,
  /** The account of the credential this phone holds, the same source as everywhere else; throws when there is none. */
  accountId(): string {
    const claims = decodeSurfaceClaims();
    if (claims === null) throw new Error('recordings: this phone holds no usable credential');
    return claims.accountId;
  },
};
