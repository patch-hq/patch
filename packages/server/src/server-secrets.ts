// The server's own secrets (spec/10): which there are, and where a build from
// before the sealed store kept each in plain. Opening seals any plain copy and
// leaves it in place; `removePlainServerSecrets` is the later, separate step.

import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { accountDirOf, artifactsDirOf, writeJsonDurable } from './account-data.js';
import { removePlainSecrets, sealPlainSecrets, type PlainSecret } from './sealed-migrate.js';
import { SealedStoreError, openSealedStore, type SealedStore } from './sealed-store.js';
import { defaultKeysDir, platformKeyStore } from './secrets-key/index.js';

export const ACCOUNT_SIGNING_KEY = 'account-signing-key';
export const RELAY_KEY = 'relay-key';
export const LOCAL_ADMIN_TOKEN = 'local-admin-token';
export const INTERNAL_TOKEN = 'internal-token';
export const ARTIFACT_LINK_SECRET = 'artifact-link-secret';

function plainFile(name: string, path: string): PlainSecret {
  return {
    name,
    where: path,
    read: () => (existsSync(path) ? readFileSync(path, 'utf8').trim() : undefined),
    remove: () => rmSync(path),
  };
}

type RawRegistry = { account?: { userPrivateKey?: string } | null };

function plainAccountKey(dataDir: string): PlainSecret & { accountExists(): boolean } {
  const path = join(dataDir, 'registry.json');
  const load = (): RawRegistry =>
    existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as RawRegistry) : {};
  return {
    name: ACCOUNT_SIGNING_KEY,
    where: path,
    accountExists: () => Boolean(load().account),
    read: () => load().account?.userPrivateKey,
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

/**
 * The data folder's sealed store, holding every secret the folder has. Throws
 * when a plain copy and the sealed one differ, and when the registry has an
 * account whose signing key is nowhere: a new key would orphan every device.
 */
export function openServerSecrets(dataDir: string): SealedStore {
  const store = openSealedStore(dataDir, (name) =>
    platformKeyStore({ accountDir: join(dataDir, name), dataDir, keysDir: defaultKeysDir() }),
  );
  sealPlainSecrets(store, plainSecrets(dataDir));
  if (plainAccountKey(dataDir).accountExists() && store.get(ACCOUNT_SIGNING_KEY) === undefined) {
    throw new SealedStoreError(
      `${join(dataDir, 'registry.json')} has an account, but its signing key is neither there nor sealed. ` +
        'Patch will not make a new key over an existing account: restore the data folder from a backup that has it.',
    );
  }
  return store;
}

/**
 * Remove the plain copies an older build needs; after this only this build and later start on the folder.
 * Nothing calls this yet: this release keeps the plain copies (deploy.md § Going back).
 */
export function removePlainServerSecrets(dataDir: string, store: SealedStore): void {
  removePlainSecrets(store, plainSecrets(dataDir));
}
