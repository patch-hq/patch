// The server's own secrets (spec/10): which there are, and where a build from
// before the sealed store kept each in plain. Opening seals any plain copy and
// leaves it in place; `removePlainServerSecrets` is the later, separate step.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadUserIdentity } from '@patch/auth';
import { accountDirOf, artifactsDirOf, writeJsonDurable } from './account-data.js';
import { removePlainSecrets, sealPlainSecrets, type PlainSecret } from './sealed-migrate.js';
import { SealedStoreError, openSealedStore, type SealedStore } from './sealed-store.js';
import { defaultKeysDir, platformKeyStore } from './secrets-key/index.js';

export const ACCOUNT_SIGNING_KEY = 'account-signing-key';
export const RELAY_KEY = 'relay-key';
export const LOCAL_ADMIN_TOKEN = 'local-admin-token';
/** When recovery last made the signing key and the local secret anew, in ms. */
export const KEYS_REPLACED_AT = 'keys-replaced-at';
export const INTERNAL_TOKEN = 'internal-token';
export const ARTIFACT_LINK_SECRET = 'artifact-link-secret';

/** The names whose plain copies do not follow yet, sealed in the same write as their new values. */
const COPIES_DUE = 'plain-copies-due';

function plainFile(name: string, path: string): PlainSecret {
  return {
    name,
    where: path,
    read: () => (existsSync(path) ? readFileSync(path, 'utf8').trim() : undefined),
    write(value) {
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.tmp.${process.pid}`;
      writeFileSync(tmp, value, { mode: 0o600, flush: true });
      renameSync(tmp, path);
    },
    remove: () => rmSync(path),
  };
}

type RawRegistry = { account?: { userPublicKey: string; userPrivateKey?: string } | null };

function plainAccountKey(dataDir: string): PlainSecret & { accountExists(): boolean } {
  const path = join(dataDir, 'registry.json');
  const load = (): RawRegistry =>
    existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as RawRegistry) : {};
  return {
    name: ACCOUNT_SIGNING_KEY,
    where: path,
    accountExists: () => Boolean(load().account),
    read: () => load().account?.userPrivateKey,
    /** The registry's public key follows the sealed one; a plain private key is kept in step, never added. */
    write(value) {
      const registry = load();
      if (!registry.account) return;
      registry.account.userPublicKey = loadUserIdentity(value).publicKey;
      if (registry.account.userPrivateKey !== undefined) registry.account.userPrivateKey = value;
      writeJsonDurable(path, registry);
    },
    remove() {
      const registry = load();
      delete registry.account?.userPrivateKey;
      writeJsonDurable(path, registry);
    },
  };
}

function plainSecrets(dataDir: string): PlainSecret[] {
  const accountDir = accountDirOf(dataDir);
  return [
    plainAccountKey(dataDir),
    plainFile(RELAY_KEY, join(dataDir, 'relay.key')),
    plainFile(LOCAL_ADMIN_TOKEN, join(dataDir, 'local-admin.token')),
    plainFile(INTERNAL_TOKEN, join(dataDir, 'internal.token')),
    ...(accountDir
      ? [plainFile(ARTIFACT_LINK_SECRET, join(artifactsDirOf(accountDir), '.link-secret'))]
      : []),
  ];
}

const sealedStoreOf = (dataDir: string): SealedStore =>
  openSealedStore(dataDir, (name) =>
    platformKeyStore({ accountDir: join(dataDir, name), dataDir, keysDir: defaultKeysDir() }),
  );

/** One secret, for a process beside the server, whose folder it only reads. */
export const readServerSecret = (dataDir: string, name: string): string | undefined =>
  sealedStoreOf(dataDir).get(name);

/**
 * The data folder's sealed store, holding every secret the folder has. Throws
 * when a plain copy and the sealed one differ, and when the registry has an
 * account whose signing key is nowhere: a new key would orphan every device.
 */
export function openServerSecrets(dataDir: string): SealedStore {
  const store = sealedStoreOf(dataDir);
  const keeping = keepingPlainCopies(dataDir, store);
  sealPlainSecrets(store, plainSecrets(dataDir));
  if (plainAccountKey(dataDir).accountExists() && store.get(ACCOUNT_SIGNING_KEY) === undefined) {
    throw new SealedStoreError(
      `${join(dataDir, 'registry.json')} has an account, but its signing key is neither there nor sealed. ` +
        'Patch will not make a new key over an existing account: restore the data folder from a backup that has it.',
    );
  }
  return keeping;
}

/**
 * `store`, writing each secret it takes to its plain file too. A release before the sealed store that
 * found none would make its own, and this one would then refuse to start on the two. The sealed write is
 * the change; copies that a stop kept from following it are written on the next open.
 */
function keepingPlainCopies(dataDir: string, store: SealedStore): SealedStore {
  const writeCopies = (): void => {
    const due = JSON.parse(store.get(COPIES_DUE) ?? '[]') as string[];
    if (due.length === 0) return;
    for (const secret of plainSecrets(dataDir)) {
      if (due.includes(secret.name)) secret.write(store.get(secret.name)!);
    }
    store.set({ [COPIES_DUE]: '[]' });
  };
  writeCopies();
  const keeping: SealedStore = {
    get: (name) => store.get(name),
    set(values) {
      writeCopies();
      store.set({ ...values, [COPIES_DUE]: JSON.stringify(Object.keys(values)) });
      writeCopies();
    },
    getOrCreate(name, make) {
      const existing = store.get(name);
      if (existing !== undefined) return existing;
      const made = make();
      keeping.set({ [name]: made });
      return made;
    },
  };
  return keeping;
}

/**
 * Remove the plain copies an older build needs; after this only this build and later start on the folder.
 * Nothing calls this yet: this release keeps the plain copies (deploy.md § Going back).
 */
export function removePlainServerSecrets(dataDir: string, store: SealedStore): void {
  removePlainSecrets(store, plainSecrets(dataDir));
}
