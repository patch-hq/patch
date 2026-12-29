// This device's key (spec/10 § Renewal). The desktop app's is kept by its shell,
// which signs for the page (§ On the desktop). A browser's is an Ed25519 keypair
// made once and kept in this origin's storage; only the public half is ever
// sent. The credential is bound to it (`POST /api/auth/device-key`), and signing
// with it is what renews the credential when it runs out. The phone's is
// apps/mobile/src/lib/deviceKey.ts.
//
// It is held in IndexedDB as a key the browser signs with and never gives out,
// so script that reads this page's storage cannot take it. A seed in
// localStorage is moved there on first use, the same key, so the sign-in bound
// to it goes on renewing. Where it is not sealed (`sealsHere`, `seal`), the
// seed in localStorage is the key.

import * as ed from '@noble/ed25519';
import { sha512 } from '@noble/hashes/sha512';
import { getDesktopBridge } from './desktopBridge.js';

ed.etc.sha512Sync = (...m: Uint8Array[]): Uint8Array => sha512(ed.etc.concatBytes(...m));

const DEVICE_PRIVATE_KEY = 'patch.devicePrivateKey.v1';
const SEED_BYTES = 32;
/** What precedes the seed in an Ed25519 PKCS#8 key (RFC 8410). */
const PKCS8_HEAD = [48, 46, 2, 1, 0, 48, 5, 6, 3, 43, 101, 112, 4, 34, 4, 32];

interface SealedKey {
  publicKey: string;
  privateKey: CryptoKey;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(s: string): Uint8Array {
  const binary = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

/** The key already kept here, if any. Keeps `made` when there is none, so the first of two tabs making one wins. */
function kept(made?: SealedKey): Promise<SealedKey | undefined> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('patch-device', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('keys');
    open.onerror = () => reject(open.error ?? new Error('device key storage unavailable'));
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('keys', made ? 'readwrite' : 'readonly', { durability: 'strict' });
      const keys = tx.objectStore('keys');
      const held = keys.get('device') as IDBRequest<SealedKey | undefined>;
      held.onsuccess = () => {
        if (made && !held.result) keys.put(made, 'device');
      };
      tx.oncomplete = () => {
        db.close();
        resolve(held.result);
      };
      tx.onabort = () => {
        db.close();
        reject(tx.error ?? new Error('device key storage failed'));
      };
    };
  });
}

/** `seed` as a key that signs and cannot be read back, or null in a browser without Ed25519. */
async function seal(seed: Uint8Array): Promise<CryptoKey | null> {
  try {
    const pkcs8 = Uint8Array.from([...PKCS8_HEAD, ...seed]);
    return await crypto.subtle.importKey('pkcs8', pkcs8, 'Ed25519', false, ['sign']);
  } catch (e) {
    if ((e as Error).name === 'NotSupportedError') return null;
    throw e;
  }
}

/**
 * Whether this page's key is sealed. Not on plain http, which has no WebCrypto; nor in a desktop
 * app whose shell does not keep the key yet and has to be able to read it to take it over.
 */
const sealsHere = (): boolean =>
  (crypto as Partial<Crypto>).subtle !== undefined && !('patch' in window);

/** This device's key, made on first use. */
async function deviceKey(): Promise<SealedKey | { publicKey: string; seed: Uint8Array }> {
  const stored = window.localStorage.getItem(DEVICE_PRIVATE_KEY);
  const sealed = sealsHere() ? await kept() : undefined;
  if (sealed) {
    window.localStorage.removeItem(DEVICE_PRIVATE_KEY);
    return sealed;
  }
  const seed =
    stored !== null ? fromBase64Url(stored) : crypto.getRandomValues(new Uint8Array(SEED_BYTES));
  const publicKey = toBase64Url(ed.getPublicKey(seed));
  const privateKey = sealsHere() ? await seal(seed) : null;
  if (privateKey === null) {
    window.localStorage.setItem(DEVICE_PRIVATE_KEY, toBase64Url(seed));
    return { publicKey, seed };
  }
  // The seed goes only once the kept key has been read back, above.
  await kept({ publicKey, privateKey });
  return deviceKey();
}

/** This device's public key, base64url, made on first use. */
export async function devicePublicKey(): Promise<string> {
  return getDesktopBridge()?.signIn?.devicePublicKey ?? (await deviceKey()).publicKey;
}

/** `message` signed with this device's key, base64url. */
export async function signWithDeviceKey(message: string): Promise<string | null> {
  const shell = getDesktopBridge()?.signIn;
  if (shell) return shell.sign(message);
  const key = await deviceKey();
  const bytes = new TextEncoder().encode(message);
  return toBase64Url(
    'seed' in key
      ? ed.sign(bytes, key.seed)
      : new Uint8Array(await crypto.subtle.sign('Ed25519', key.privateKey, bytes)),
  );
}
