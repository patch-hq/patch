// This browser's (or desktop app's) device key (spec/10 § Renewal). An Ed25519
// keypair made once and kept in this origin's storage; only the public half is
// ever sent. The credential is bound to it (`POST /api/auth/device-key`), and
// signing with it is what renews the credential when it runs out. The phone's
// is apps/mobile/src/lib/deviceKey.ts.
//
// NO FALLBACK: a random source that does not give 32 bytes throws rather than
// making a weak key.

import * as ed from '@noble/ed25519';
import { sha512 } from '@noble/hashes/sha512';

ed.etc.sha512Sync = (...m: Uint8Array[]): Uint8Array => sha512(ed.etc.concatBytes(...m));

const DEVICE_PRIVATE_KEY = 'patch.devicePrivateKey.v1';
const SEED_BYTES = 32;

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(s: string): Uint8Array {
  const binary = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

function seed(): Uint8Array {
  const stored = window.localStorage.getItem(DEVICE_PRIVATE_KEY);
  if (stored) return fromBase64Url(stored);
  const fresh = crypto.getRandomValues(new Uint8Array(SEED_BYTES));
  if (fresh.length !== SEED_BYTES)
    throw new Error('deviceKey: the random source gave too few bytes');
  window.localStorage.setItem(DEVICE_PRIVATE_KEY, toBase64Url(fresh));
  return fresh;
}

/** This device's public key, base64url, made on first use. */
export function devicePublicKey(): string {
  return toBase64Url(ed.getPublicKey(seed()));
}

/** `message` signed with this device's key, base64url. */
export function signWithDeviceKey(message: string): string {
  return toBase64Url(ed.sign(new TextEncoder().encode(message), seed()));
}
