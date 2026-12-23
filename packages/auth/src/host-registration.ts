// The proof a host gives when it redeems a registration code (spec/10 § Host registration):
// its own signature over everything it is registering, made with the private key that never
// leaves it. The server hands the daemonKey only to the request carrying that proof.

import * as ed from '@noble/ed25519';
import { base64UrlToBytes, bytesToBase64Url } from './base64url.js';
import { privateKeyBytes, publicKeyBytes } from './identity.js';

export interface HostRegistration {
  nonce: string;
  hostId: string;
  label: string;
  /** The host's Ed25519 public key, base64url. */
  publicKey: string;
}

// JSON, so no field can run into the next.
function message(r: HostRegistration): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify(['patch-host-register', r.nonce, r.hostId, r.label, r.publicKey]),
  );
}

export function signHostRegistration(r: HostRegistration, privateKey: string): string {
  return bytesToBase64Url(ed.sign(message(r), privateKeyBytes(privateKey)));
}

/** Whether `signature` was made over `r` by the private half of `r.publicKey`. */
export function verifyHostRegistration(r: HostRegistration, signature: string): boolean {
  try {
    return ed.verify(base64UrlToBytes(signature), message(r), publicKeyBytes(r.publicKey));
  } catch {
    return false;
  }
}
