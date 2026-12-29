// This phone's device check (spec/10 § Device check) for the shared flow: a Keystore key that signs with the
// fingerprint or the screen lock, one key for each surface id (nativeDeviceCheck.ts).

import { usePresenceStore, type DeviceChecker } from '@patch/client';
import { deviceIdentity } from './deviceIdentity';
import { CheckError, keyStatus, makeKey, signCheck } from './nativeDeviceCheck';

const surfaceId = (): string => {
  const id = usePresenceStore.getState().surfaceId;
  if (id === null) throw new Error('The server has not named this device yet');
  return id;
};

export const INVALIDATED_WORDS =
  "Android reset this device's check. Revoke it on another device, then pair again";
const LOCKED_WORDS = 'Too many tries. Wait, then approve again';

/** What a native refusal is to a person, for the ones the shared flow has no stop for. */
function words(e: CheckError): Error {
  if (e.code === 'check_invalidated') return new Error(INVALIDATED_WORDS);
  if (e.code === 'check_locked') return new Error(LOCKED_WORDS);
  return e;
}

export const androidChecker: DeviceChecker = {
  kind: 'p256',

  async status() {
    const { state } = await keyStatus(surfaceId()).catch((e: unknown) => {
      throw e instanceof CheckError ? words(e) : e;
    });
    if (state === 'invalidated') throw new Error(INVALIDATED_WORDS);
    if (state === 'no_lock') return 'no-policy';
    if (state === 'unsupported') return 'unsupported';
    return 'ready';
  },

  async prove(challenge, what, setUp) {
    const device = surfaceId();
    try {
      if ((await keyStatus(device)).state === 'none') await makeKey(device);
      const { signature, publicKey } = await signCheck(device, challenge.message, what);
      return {
        id: challenge.id,
        kind: 'p256',
        signature,
        ...(setUp ? { publicKey } : {}),
      };
    } catch (e) {
      if (e instanceof CheckError) {
        if (e.code === 'check_cancelled') return 'cancelled';
        throw words(e);
      }
      throw e;
    }
  },
};

/** How this device is named to the others when it asks to be allowed. */
export const checkerLabel = (): string => deviceIdentity().deviceName;
