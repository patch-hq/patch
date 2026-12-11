// An account's secrets key (spec/01 § Settings). The key that locks
// `accounts/<folder>/secrets.json` is kept outside the data folder — in the
// Keychain on a Mac, in a systemd per-user credential on Linux — so a copy or a
// backup of the data folder cannot be read. NO FALLBACK: a computer with neither
// cannot keep the key, and says so.

import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { defaultServerHome } from '../config.js';
import { decrypt } from './crypto.js';
import { keychainStore } from './keychain.js';
import { KeyStoreError, keyFromText, keyToText, run } from './store.js';
import type { AccountKeyStore, Run } from './store.js';
import { systemdCredsStore } from './systemd-creds.js';

export { decrypt, encrypt } from './crypto.js';
export { KeyStoreError } from './store.js';
export type { AccountKeyStore } from './store.js';

/** Where Linux keeps the credentials: beside the data folder, in the server's home. */
export const defaultKeysDir = (): string => join(defaultServerHome(), 'keys');

/** Where the key of the account in `accountDir` is kept. `keysDir` is the Linux credential folder. */
export interface KeyStoreSpot {
  accountDir: string;
  keysDir: string;
  platform?: NodeJS.Platform;
  run?: Run;
}

export function platformKeyStore(spot: KeyStoreSpot): AccountKeyStore {
  const folder = basename(spot.accountDir);
  const platform = spot.platform ?? process.platform;
  if (platform === 'darwin') return keychainStore(folder, spot.run ?? run);
  if (platform === 'linux') return systemdCredsStore(folder, spot.keysDir, spot.run ?? run);
  const refuse = (): never => {
    throw new KeyStoreError(
      `Patch can't keep its keys safe on this kind of computer (${platform}).`,
    );
  };
  return { get: refuse, set: refuse };
}

/** Throws unless `secrets.json` (when there is one) decrypts with `key`. */
function checkSecrets(key: Buffer, secretsPath: string): void {
  if (existsSync(secretsPath)) decrypt(key, readFileSync(secretsPath, 'utf8'), secretsPath);
}

/** The key is not stored anywhere, but the secrets it locked are. */
export class KeyMissing extends Error {}

/**
 * The account's key, from its store. A server from before keys left the data
 * folder still has `secrets.key` there: it is wrapped into the store, checked
 * against `secrets.json` by reading it back, and only then deleted. Anything
 * that fails leaves the file where it is. A fresh account gets a key made
 * straight into the store.
 */
export function obtainKey(store: AccountKeyStore, accountDir: string): Buffer {
  const secretsPath = join(accountDir, 'secrets.json');
  const legacy = join(accountDir, 'secrets.key');
  if (existsSync(legacy)) {
    try {
      const key = keyFromText(readFileSync(legacy, 'utf8'));
      const held = store.get();
      if (held && !held.equals(key)) {
        throw new Error('a different key is already stored for this account');
      }
      store.set(key);
      const stored = store.get();
      if (!stored?.equals(key)) throw new Error('the stored key did not read back the same');
      checkSecrets(stored, secretsPath);
      rmSync(legacy);
      return stored;
    } catch (err) {
      throw new KeyStoreError(
        `${legacy} could not be moved out of the data folder, so it stays there: ${(err as Error).message}`,
      );
    }
  }
  const stored = store.get();
  if (stored) return stored;
  if (existsSync(secretsPath)) throw new KeyMissing();
  const made = randomBytes(32);
  store.set(made);
  return made;
}

/** Every account folder's key, as text, for a move (the source is frozen). */
export function exportKeys(
  dataDir: string,
  keysDir: string,
  storeFor: (spot: KeyStoreSpot) => AccountKeyStore,
): Record<string, string> {
  const root = join(dataDir, 'accounts');
  const out: Record<string, string> = {};
  for (const e of existsSync(root) ? readdirSync(root, { withFileTypes: true }) : []) {
    if (!e.isDirectory()) continue;
    const key = storeFor({ accountDir: join(root, e.name), keysDir }).get();
    if (key) out[e.name] = keyToText(key);
  }
  return out;
}

/**
 * Keep the keys a move carried. Each must decrypt that account's `secrets.json`
 * in `dataDir` before anything is stored, and must read back from the store.
 */
export function importKeys(
  dataDir: string,
  keysDir: string,
  keys: Record<string, string>,
  storeFor: (spot: KeyStoreSpot) => AccountKeyStore,
): void {
  const parsed = Object.entries(keys).map(([folder, text]) => {
    const key = keyFromText(text);
    const accountDir = join(dataDir, 'accounts', folder);
    checkSecrets(key, join(accountDir, 'secrets.json'));
    return { key, accountDir };
  });
  for (const { key, accountDir } of parsed) {
    const store = storeFor({ accountDir, keysDir });
    store.set(key);
    if (!store.get()?.equals(key))
      throw new KeyStoreError('the stored key did not read back the same');
  }
}
