// An account's secrets key (spec/01 § Settings). The key that locks
// `accounts/<folder>/secrets.json` is kept outside the data folder — in the
// Keychain on a Mac, in a systemd per-user credential on Linux, or in the
// folder the operator names with PATCH_KEY_DIR, which is then the store whatever
// the platform — so a copy or a backup of the data folder cannot be read. NO
// FALLBACK: a computer with none of these cannot keep the key, and says so.

import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { defaultServerHome } from '../config.js';
import { checkSealedKey, sealedKeyName } from '../sealed-store.js';
import { decrypt } from './crypto.js';
import { checkKeyDir, keyDirStore } from './key-dir.js';
import { keychainStore } from './keychain.js';
import { KEY_DIR_HINT, KeyStoreError, keyFromText, keyToText, run } from './store.js';
import type { AccountKeyStore, Run } from './store.js';
import { checkSystemdCreds, systemdCredsStore } from './systemd-creds.js';

export { decrypt, encrypt } from './crypto.js';
export { KeyStoreError } from './store.js';
export type { AccountKeyStore } from './store.js';

/** Where Linux keeps the credentials: beside the data folder, in the server's home. */
export const defaultKeysDir = (): string => join(defaultServerHome(), 'keys');

/**
 * Where a key is kept: under the last part of `accountDir`, which for the
 * server's own key is the name its sealed file gives. `dataDir` is the data
 * folder the key belongs to; `keysDir` is the Linux credential folder.
 */
export interface KeyStoreSpot {
  accountDir: string;
  dataDir: string;
  keysDir: string;
  /** The operator's key folder; `PATCH_KEY_DIR` when not given. */
  keyDir?: string | undefined;
  platform?: NodeJS.Platform;
  run?: Run;
}

/** The one key store this server uses: which it is, whether it works, and the store of one key. */
function keyStoreAt(spot: Omit<KeyStoreSpot, 'accountDir'>): {
  kind: string;
  check(): void;
  named(name: string): AccountKeyStore;
} {
  const keyDir = 'keyDir' in spot ? spot.keyDir : process.env['PATCH_KEY_DIR'];
  const platform = spot.platform ?? process.platform;
  const runner = spot.run ?? run;
  if (keyDir) {
    return {
      kind: `the key folder ${keyDir} (PATCH_KEY_DIR)`,
      check: () => checkKeyDir(keyDir, spot.dataDir),
      named: (name) => keyDirStore(name, keyDir, spot.dataDir),
    };
  }
  if (platform === 'darwin') {
    return {
      kind: 'the Keychain',
      check: () => undefined,
      named: (name) => keychainStore(name, runner),
    };
  }
  if (platform === 'linux') {
    return {
      kind: 'systemd user credentials',
      check: () => checkSystemdCreds(runner),
      named: (name) => systemdCredsStore(name, spot.keysDir, runner),
    };
  }
  const refuse = (): never => {
    throw new KeyStoreError(
      `Patch can't keep its keys safe on this kind of computer (${platform}). ${KEY_DIR_HINT}`,
    );
  };
  return { kind: 'none', check: refuse, named: () => ({ get: refuse, set: refuse }) };
}

export function platformKeyStore(spot: KeyStoreSpot): AccountKeyStore {
  return keyStoreAt(spot).named(basename(spot.accountDir));
}

/** Which key store this server uses, having checked that it works; throws `KeyStoreError` when the machine has none. */
export function usableKeyStore(spot: Omit<KeyStoreSpot, 'accountDir'>): string {
  const store = keyStoreAt(spot);
  store.check();
  return store.kind;
}

/** The files in an account folder that its key locks. */
const LOCKED_FILES = ['secrets.json', 'webhook-secrets.json'];

/** Throws unless each locked file in the account folder decrypts with `key`. */
function checkSecrets(key: Buffer, accountDir: string): void {
  for (const name of LOCKED_FILES) {
    const path = join(accountDir, name);
    if (existsSync(path)) decrypt(key, readFileSync(path, 'utf8'), path);
  }
}

/** The key is not stored anywhere, but the secrets it locked are. */
export class KeyMissing extends Error {}

/** Throws unless what the account folder has locked can be read now. Writes nothing and makes no key. */
export function checkLockedFiles(store: AccountKeyStore, accountDir: string): void {
  const locked = LOCKED_FILES.filter((name) => existsSync(join(accountDir, name)));
  if (locked.length === 0) return;
  const key = store.get();
  if (!key) {
    throw new KeyMissing(
      `${join(accountDir, locked[0]!)} is locked, and this computer's key store does not hold its key`,
    );
  }
  checkSecrets(key, accountDir);
}

/** The account's key, from its store. A fresh account gets a key made straight into the store. */
export function obtainKey(store: AccountKeyStore, accountDir: string): Buffer {
  const stored = store.get();
  if (stored) return stored;
  if (LOCKED_FILES.some((name) => existsSync(join(accountDir, name)))) throw new KeyMissing();
  const made = randomBytes(32);
  store.set(made);
  if (!store.get()?.equals(made)) throw new KeyStoreError('the key store did not keep the new key');
  return made;
}

/** Every account folder's key and the server's own, as text, for a move (the source is frozen). */
export function exportKeys(
  dataDir: string,
  keysDir: string,
  storeFor: (spot: KeyStoreSpot) => AccountKeyStore,
): Record<string, string> {
  const root = join(dataDir, 'accounts');
  const out: Record<string, string> = {};
  for (const e of existsSync(root) ? readdirSync(root, { withFileTypes: true }) : []) {
    if (!e.isDirectory()) continue;
    const key = storeFor({ accountDir: join(root, e.name), dataDir, keysDir }).get();
    if (key) out[e.name] = keyToText(key);
  }
  const serverKey = sealedKeyName(dataDir);
  if (serverKey !== null) {
    const key = storeFor({ accountDir: join(dataDir, serverKey), dataDir, keysDir }).get();
    if (!key) throw new KeyStoreError(`the server key "${serverKey}" is not in the key store`);
    out[serverKey] = keyToText(key);
  }
  return out;
}

/**
 * Keep the keys a move carried. Each must decrypt what it locks in `dataDir`
 * (an account's `secrets.json`, the server's sealed file) before anything is
 * stored, and must read back from the store. A sealed file needs its key.
 */
export function importKeys(
  dataDir: string,
  keysDir: string,
  keys: Record<string, string>,
  storeFor: (spot: KeyStoreSpot) => AccountKeyStore,
): void {
  const serverKey = sealedKeyName(dataDir);
  if (serverKey !== null && keys[serverKey] === undefined) {
    throw new KeyStoreError(`the server key "${serverKey}" did not come with the data folder`);
  }
  const parsed = Object.entries(keys).map(([name, text]) => {
    const key = keyFromText(text);
    if (name === serverKey) {
      checkSealedKey(dataDir, key);
      return { key, accountDir: join(dataDir, name) };
    }
    const accountDir = join(dataDir, 'accounts', name);
    checkSecrets(key, accountDir);
    return { key, accountDir };
  });
  for (const { key, accountDir } of parsed) {
    const store = storeFor({ accountDir, dataDir, keysDir });
    store.set(key);
    if (!store.get()?.equals(key))
      throw new KeyStoreError('the stored key did not read back the same');
  }
}
