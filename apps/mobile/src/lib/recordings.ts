// Which recordings are this phone's to keep: its storage, and the account they belong to.

import * as FileSystem from 'expo-file-system/legacy';
import { decodeSurfaceClaims } from './credential';
import { recordingStore } from './recordingStore';

/** Below this much free space a recording is not started: it would stop part way, and say so too late. */
export const MIN_FREE_BYTES = 50 * 1024 * 1024;

/** False when the phone has too little free space to keep a recording. */
export async function roomToRecord(): Promise<boolean> {
  return (await FileSystem.getFreeDiskStorageAsync()) >= MIN_FREE_BYTES;
}

export const recordings = {
  store: recordingStore,
  /** The account of the credential this phone holds, the same source as everywhere else; throws when there is none. */
  accountId(): string {
    const claims = decodeSurfaceClaims();
    if (claims === null) throw new Error('recordings: this phone holds no usable credential');
    return claims.accountId;
  },
};
