// Keeping a surface's credential renewable, and renewing it (spec/10 § Renewal). The flow and its
// rules are shared (`renewCredentialWith` / `ensureDeviceKeyWith` in @patch/wire); a surface says
// only where its credential and device key live.

import {
  ensureDeviceKeyWith,
  renewCredentialWith,
  type CredentialKeeper,
  type RenewalOutcome,
} from '@patch/wire';
import { api } from '../rest/endpoints/index.js';
import { ApiError } from '../rest/request.js';

export type { RenewalOutcome };

/** Where this surface keeps its credential and the device key the server bound it to. */
export type RenewalKeys = Pick<
  CredentialKeeper,
  'loadCredential' | 'saveCredential' | 'devicePublicKey' | 'sign'
>;

export function credentialRenewal(keys: RenewalKeys): {
  /** Renew the expired credential with the device key it is bound to. */
  renew(now?: () => number): Promise<RenewalOutcome>;
  /** Bind the live credential to this device's key, if the server can and it is not already. */
  ensureDeviceKey(serverProtocol: number | undefined, now?: () => number): Promise<boolean>;
} {
  const keeper = (now: () => number): CredentialKeeper => ({
    ...keys,
    renew: (body) => api.renewCredential(body),
    registerDeviceKey: (body) => api.registerDeviceKey(body),
    statusOf: (e) => (e instanceof ApiError ? e.status : undefined),
    now,
  });
  return {
    renew: (now = Date.now) => renewCredentialWith(keeper(now)),
    ensureDeviceKey: (serverProtocol, now = Date.now) =>
      ensureDeviceKeyWith(keeper(now), serverProtocol),
  };
}
