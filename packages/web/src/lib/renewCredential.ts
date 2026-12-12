// Keeping this browser's (or desktop app's) credential renewable, and renewing
// it (spec/10 § Renewal). The flow and its rules are shared with the phone
// (`renewCredentialWith` / `ensureDeviceKeyWith` in @patch/wire); this binds
// them to this page's storage, device key and HTTP client.

import {
  ensureDeviceKeyWith,
  renewCredentialWith,
  type CredentialKeeper,
  type RenewalOutcome,
} from '@patch/wire';
import { api, ApiError } from '../api/rest.js';
import { loadCredential, saveCredential } from './credential.js';
import { devicePublicKey, signWithDeviceKey } from './deviceKey.js';

function keeper(now: () => number): CredentialKeeper {
  return {
    loadCredential,
    saveCredential,
    devicePublicKey,
    sign: signWithDeviceKey,
    renew: (body) => api.renewCredential(body),
    registerDeviceKey: (body) => api.registerDeviceKey(body),
    statusOf: (e) => (e instanceof ApiError ? e.status : undefined),
    now,
  };
}

/** The renewal under way, which every caller that meets the expired credential waits for. */
let inFlight: Promise<RenewalOutcome> | null = null;

/**
 * Renew the expired credential with the device key it is bound to. One at a
 * time: the socket and every REST call that met the expired credential share it.
 */
export function renewSession(now: () => number = Date.now): Promise<RenewalOutcome> {
  inFlight ??= renewCredentialWith(keeper(now)).finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/** Bind the live credential to this device's key, if the server can and it is not already. */
export function ensureDeviceKey(
  serverProtocol: number | undefined,
  now: () => number = Date.now,
): Promise<boolean> {
  return ensureDeviceKeyWith(keeper(now), serverProtocol);
}
