// Keeping this phone's credential renewable, and renewing it (spec/10 §
// Renewal). The flow and its rules are shared with web and desktop
// (`renewCredentialWith` / `ensureDeviceKeyWith` in @patch/wire); this binds
// them to the phone's storage, device key and HTTP client.

import {
  ensureDeviceKeyWith,
  renewCredentialWith,
  type CredentialKeeper,
  type RenewalOutcome,
} from '@patch/wire';
import { api, ApiError } from '@patch/client';
import { loadCredential, saveCredential } from './credential';
import { getOrCreateDeviceKeypair, signWithDeviceKey } from './deviceKey';

export type { RenewalOutcome };

function keeper(now: () => number): CredentialKeeper {
  return {
    loadCredential,
    saveCredential,
    devicePublicKey: () => getOrCreateDeviceKeypair().publicKey,
    sign: signWithDeviceKey,
    renew: (body) => api.renewCredential(body),
    registerDeviceKey: (body) => api.registerDeviceKey(body),
    statusOf: (e) => (e instanceof ApiError ? e.status : undefined),
    now,
  };
}

/** Renew the expired credential with the device key it is bound to. */
export function renewCredential(now: () => number = Date.now): Promise<RenewalOutcome> {
  return renewCredentialWith(keeper(now));
}

/** Bind the live credential to this phone's key, if the server can and it is not already. */
export function ensureDeviceKey(
  serverProtocol: number | undefined,
  now: () => number = Date.now,
): Promise<boolean> {
  return ensureDeviceKeyWith(keeper(now), serverProtocol);
}
