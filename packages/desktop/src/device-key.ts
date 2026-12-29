// This desktop app's device key (spec/10 § Renewal), sealed on disk and used
// here in the main process: a page asks for a signature and never holds the key.

import { createPrivateKey, createPublicKey, randomBytes, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openAs, sealAs, writeWhole, type KeyStore } from './key-store';

/** What precedes the seed in an Ed25519 PKCS#8 key (RFC 8410). */
const PKCS8_HEAD = Buffer.from('302e020100300506032b657004220420', 'hex');
const SEED_BYTES = 32;

/** Where the key is kept. It is made when the app's window first opens. */
export const deviceKeyFile = (userData: string): string => join(userData, 'device-key');

/** What the page kept besides its sign-in, held here while its storage is cleared of the key. */
export const pageStorageFile = (userData: string): string => join(userData, 'page-storage.held');

export interface DeviceKey {
  /** base64url, as the server records it. */
  publicKey: string;
  /** `message` signed, base64url. */
  sign(message: string): string;
}

/** Whether `text` is a device key as the page used to keep it: a base64url seed. */
export const isSeed = (text: string | undefined): text is string =>
  text !== undefined &&
  /^[A-Za-z0-9_-]+$/.test(text) &&
  Buffer.from(text, 'base64url').length === SEED_BYTES;

export const newSeed = (): string => randomBytes(SEED_BYTES).toString('base64url');

export function keepSeed(file: string, seed: string, keyStore: KeyStore): void {
  writeWhole(file, sealAs(keyStore, 'device-key', seed));
}

export function readDeviceKey(file: string, keyStore: KeyStore): DeviceKey {
  const seed = openAs(keyStore, 'device-key', readFileSync(file, 'utf8'), file);
  if (!isSeed(seed)) throw new Error(`${file} does not hold a device key.`);
  const key = createPrivateKey({
    key: Buffer.concat([PKCS8_HEAD, Buffer.from(seed, 'base64url')]),
    format: 'der',
    type: 'pkcs8',
  });
  return {
    publicKey: createPublicKey(key).export({ format: 'jwk' }).x as string,
    sign: (message) => sign(null, Buffer.from(message), key).toString('base64url'),
  };
}
