// Renewing this phone's credential when the server says it has expired
// (spec/10 § Renewal). The phone proves it is the device that paired by
// signing with the device key it paired with; the server answers with a fresh
// credential and the pairing carries on. Only a refusal (403: the credential
// is not bound to a device key, the proof does not match, or the phone was
// removed) ends it. Anything else — no answer, a server error — is tried again.

import { renewalProofMessage } from '@patch/wire';
import { api, ApiError } from '../api/rest';
import { loadCredential, saveCredential } from './credential';
import { signWithDeviceKey } from './deviceKey';

/** The sign-out reason when an expired credential could not be renewed (app/pair.tsx says it in words). */
export const SESSION_EXPIRED = 'session expired';

export type RenewalOutcome =
  | { kind: 'renewed' }
  /** The server will not renew it: the phone pairs again. */
  | { kind: 'refused'; reason: string }
  /** No answer, or a server failure: try again later. */
  | { kind: 'failed'; reason: string };

export async function renewCredential(now: () => number = Date.now): Promise<RenewalOutcome> {
  const credential = loadCredential();
  if (!credential) return { kind: 'refused', reason: 'no credential' };
  const at = Math.floor(now() / 1000);
  let signature: string;
  try {
    signature = signWithDeviceKey(renewalProofMessage(credential, at));
  } catch (e) {
    return { kind: 'refused', reason: (e as Error).message };
  }
  try {
    const res = await api.renewCredential({ credential, at, signature });
    saveCredential(res.credential);
    return { kind: 'renewed' };
  } catch (e) {
    if (e instanceof ApiError && (e.status === 403 || e.status === 400 || e.status === 404)) {
      // 404: a server from before renewal existed. It cannot renew, so neither can we.
      return { kind: 'refused', reason: e.message };
    }
    return { kind: 'failed', reason: (e as Error).message };
  }
}
