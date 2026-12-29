// One sealed file of named secrets in a data folder, `server-secrets.json`:
// AES-256-GCM under a 32-byte key that is kept in the platform key store, never
// in the folder. The file names its key in clear, so two servers under one user
// each find their own. NO FALLBACK: a sealed file whose key is missing or wrong
// is an error for whoever opens it.

import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonDurable } from './account-data.js';
import { decrypt, encrypt } from './secrets-key/crypto.js';
import type { AccountKeyStore } from './secrets-key/store.js';

export const SEALED_FILE = 'server-secrets.json';

/** The sealed file cannot be opened, or would not keep what was put in it. The message is for the person. */
export class SealedStoreError extends Error {}

export interface SealedStore {
  get(name: string): string | undefined;
  /** All of them in one write: a stop leaves every one as it was, or every one changed. */
  set(values: Record<string, string>): void;
  getOrCreate(name: string, make: () => string): string;
}

interface SealedFile {
  /** The key store name of the key that locks `sealed`. */
  key: string;
  sealed: string;
}

function readSealedFile(path: string): SealedFile | null {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  const file = JSON.parse(raw) as Partial<SealedFile>;
  if (typeof file.key !== 'string' || typeof file.sealed !== 'string') {
    throw new SealedStoreError(`${path} is not a patch server secrets file`);
  }
  return { key: file.key, sealed: file.sealed };
}

/** The key store name of the key that locks `dataDir`'s sealed file, or null when it has none. */
export function sealedKeyName(dataDir: string): string | null {
  return readSealedFile(join(dataDir, SEALED_FILE))?.key ?? null;
}

/** Throws unless `dataDir`'s sealed file decrypts with `key`. */
export function checkSealedKey(dataDir: string, key: Buffer): void {
  const path = join(dataDir, SEALED_FILE);
  const file = readSealedFile(path);
  if (file) decrypt(key, file.sealed, path);
}

/** Account folders are lowercase letters and digits only, so a name with a hyphen is never one. */
const mintKeyName = (): string => `server-${randomBytes(6).toString('hex')}`;

/**
 * Every read and write goes to the file, so two stores open on one folder agree.
 * Throws at once when the file exists and its key is missing or does not open it.
 */
export function openSealedStore(
  dataDir: string,
  keyStoreFor: (name: string) => AccountKeyStore,
): SealedStore {
  const path = join(dataDir, SEALED_FILE);
  let held: { name: string; key: Buffer } | null = null;

  const keyNamed = (name: string): Buffer => {
    if (held?.name === name) return held.key;
    const key = keyStoreFor(name).get();
    if (!key) {
      throw new SealedStoreError(
        `${path} is locked with the key "${name}", which this computer's key store does not hold. ` +
          'Patch will not start without it: bring the key over from the computer that made this data folder (`patch-server key import`).',
      );
    }
    held = { name, key };
    return key;
  };

  const mintKey = (): { name: string; key: Buffer } => {
    const made = { name: mintKeyName(), key: randomBytes(32) };
    const store = keyStoreFor(made.name);
    store.set(made.key);
    if (!store.get()?.equals(made.key)) {
      throw new SealedStoreError('the key store did not keep the new server key');
    }
    return made;
  };

  const read = (): Record<string, string> => {
    const file = readSealedFile(path);
    if (!file) return {};
    return JSON.parse(decrypt(keyNamed(file.key), file.sealed, path)) as Record<string, string>;
  };

  const write = (values: Record<string, string>): void => {
    const name = sealedKeyName(dataDir);
    held = name === null ? mintKey() : { name, key: keyNamed(name) };
    writeJsonDurable(path, {
      key: held.name,
      sealed: encrypt(held.key, JSON.stringify(values)),
    } satisfies SealedFile);
  };

  const store: SealedStore = {
    get: (name) => read()[name],
    set(values) {
      write({ ...read(), ...values });
      const kept = read();
      const lost = Object.keys(values).find((name) => kept[name] !== values[name]);
      if (lost !== undefined) {
        throw new SealedStoreError(`${path} did not read back "${lost}" as it was written`);
      }
    },
    getOrCreate(name, make) {
      const existing = read()[name];
      if (existing !== undefined) return existing;
      const made = make();
      store.set({ [name]: made });
      return made;
    },
  };
  read();
  return store;
}
