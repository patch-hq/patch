// Proving that this app holds the device key its credential is bound to (spec/10 § Proof of the
// device key): the server's challenge answered as a socket opens, and a signature on REST calls.

import {
  connectionProofMessage,
  DEVICE_PROOF_PROTOCOL,
  requestProofMessage,
  type AuthProofEvent,
} from '@patch/wire';
import { credentialPlatform, type CredentialPlatform } from '../platform.js';
import { usePresenceStore } from '../stores/presenceStore.js';

type Sign = CredentialPlatform['sign'];

/** How long one signature vouches for REST calls, well inside the few minutes the server allows. */
const REUSED_FOR_SECONDS = 60;

let last: { credential: string; at: number; proof: Promise<string | null> } | null = null;

/** The answer to the server's challenge, unsigned when this app has no key it can sign with. */
export async function answerChallenge(
  credential: string,
  challenge: string,
  sign: Sign,
): Promise<AuthProofEvent> {
  const signature = await signed(connectionProofMessage(credential, challenge), sign);
  return { type: 'auth.proof', ...(signature ? { signature } : {}) };
}

/** What a REST call with this credential carries to show it is from this device; null to a server that asks for none. */
export function requestProof(credential: string): Promise<string | null> | null {
  if ((usePresenceStore.getState().serverProtocol ?? 0) < DEVICE_PROOF_PROTOCOL) return null;
  return proofNow(credential);
}

/** The same whatever server it is for: what a screen's control socket opens with. Null when this device cannot sign. */
export function proofNow(credential: string): Promise<string | null> {
  const at = Math.floor(Date.now() / 1000);
  if (last?.credential !== credential || Math.abs(at - last.at) >= REUSED_FOR_SECONDS) {
    const { sign } = credentialPlatform();
    const proof = signed(requestProofMessage(credential, at), sign).then((s) => s && `${at}.${s}`);
    last = { credential, at, proof };
  }
  return last.proof;
}

/** Without a signature the app still connects, as one that has not proved itself: the server says what it may not do. */
async function signed(message: string, sign: Sign): Promise<string | null> {
  try {
    return await sign(message);
  } catch (e) {
    console.error('[patch] could not sign with this device key:', (e as Error).message);
    return null;
  }
}
