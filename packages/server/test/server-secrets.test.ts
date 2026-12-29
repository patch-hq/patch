// The server's sealed secrets and the two-step move out of plain files: seal
// and keep the plain copy (an older build still starts), then remove it.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { generateUserKeypair, loadUserIdentity } from '@patch/auth';
import { readLocalAdminToken } from '../src/local-admin.js';
import { Registry } from '../src/registry.js';
import { removePlainSecrets, sealPlainSecrets, type PlainSecret } from '../src/sealed-migrate.js';
import { SEALED_FILE, openSealedStore, sealedKeyName } from '../src/sealed-store.js';
import { exportKeys, importKeys } from '../src/secrets-key/index.js';
import {
  ACCOUNT_SIGNING_KEY,
  LOCAL_ADMIN_TOKEN,
  RELAY_KEY,
  openServerSecrets,
  removePlainServerSecrets,
} from '../src/server-secrets.js';
import { forgetKey, memoryKeyStore } from './helpers/key-store.js';

/** How many more files are put in place before the process dies; null lives on. */
const life = vi.hoisted(() => ({ left: null as number | null }));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  return {
    ...fs,
    renameSync: (from: string, to: string) => {
      if (life.left === 0) throw new Error('killed');
      if (life.left !== null) life.left -= 1;
      fs.renameSync(from, to);
    },
  };
});

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'patch-server-secrets-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const user = generateUserKeypair();
const RELAY = 'r'.repeat(43);
const ADMIN = 'a'.repeat(64);

/** A data folder as the build before the sealed store left it. */
function oldFolder(): void {
  writeFileSync(
    join(dir, 'registry.json'),
    JSON.stringify({
      version: 1,
      account: {
        accountId: user.publicKey,
        userPublicKey: user.publicKey,
        userPrivateKey: user.privateKey,
        createdAt: 1,
      },
      surfaces: [],
      daemonKeys: [],
    }),
  );
  writeFileSync(join(dir, 'relay.key'), RELAY);
  writeFileSync(join(dir, 'local-admin.token'), `${ADMIN}\n`);
}

/** What the build before the sealed store needs of a folder in order to start on it. */
function oldBuildStarts(): void {
  const registry = z
    .object({ account: z.object({ userPrivateKey: z.string().min(1) }).passthrough() })
    .passthrough()
    .parse(JSON.parse(readFileSync(join(dir, 'registry.json'), 'utf8')));
  expect(registry.account.userPrivateKey).toBe(user.privateKey);
  expect(readFileSync(join(dir, 'relay.key'), 'utf8').trim()).toBe(RELAY);
  expect(readFileSync(join(dir, 'local-admin.token'), 'utf8').trim()).toBe(ADMIN);
}

const keyStoreFor = (name: string) => memoryKeyStore(join(dir, name));

describe('the sealed store', () => {
  it('keeps what it is given, owner-only, readable by a second store on the folder', () => {
    const store = openSealedStore(dir, keyStoreFor);
    expect(store.get('a')).toBeUndefined();
    expect(existsSync(join(dir, SEALED_FILE))).toBe(false);
    store.set({ a: 'one' });
    expect(statSync(join(dir, SEALED_FILE)).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(dir, SEALED_FILE), 'utf8')).not.toContain('one');
    const second = openSealedStore(dir, keyStoreFor);
    second.set({ b: 'two' });
    expect(store.get('b')).toBe('two');
    expect(second.get('a')).toBe('one');
  });

  it('makes a value once', () => {
    const store = openSealedStore(dir, keyStoreFor);
    expect(store.getOrCreate('a', () => 'first')).toBe('first');
    expect(store.getOrCreate('a', () => 'second')).toBe('first');
  });

  it('names its key so that it is never an account folder, and differently per folder', () => {
    openSealedStore(dir, keyStoreFor).set({ a: 'one' });
    const name = sealedKeyName(dir)!;
    expect(name).toMatch(/^server-[0-9a-f]{12}$/);
    expect(name).not.toMatch(/^[a-z0-9]+$/);
    const other = mkdtempSync(join(tmpdir(), 'patch-server-secrets-'));
    openSealedStore(other, (n) => memoryKeyStore(join(other, n))).set({ a: 'one' });
    expect(sealedKeyName(other)).not.toBe(name);
    rmSync(other, { recursive: true, force: true });
  });

  it('refuses to open when the key is missing, and when it is the wrong key', () => {
    openSealedStore(dir, keyStoreFor).set({ a: 'one' });
    const name = sealedKeyName(dir)!;
    const key = memoryKeyStore(join(dir, name)).get()!;
    memoryKeyStore(join(dir, name)).set(Buffer.alloc(32, 7));
    expect(() => openSealedStore(dir, keyStoreFor)).toThrow(/does not decrypt/);
    forgetKey(join(dir, name));
    expect(() => openSealedStore(dir, keyStoreFor)).toThrow(/key store does not hold/);
    expect(() => openServerSecrets(dir)).toThrow(/key store does not hold/);
    memoryKeyStore(join(dir, name)).set(key);
    expect(openSealedStore(dir, keyStoreFor).get('a')).toBe('one');
  });

  it('says so when the key store does not keep a new key', () => {
    const deaf = () => ({ get: () => undefined, set: () => undefined });
    expect(() => openSealedStore(dir, deaf).set({ a: 'one' })).toThrow(/did not keep/);
    expect(existsSync(join(dir, SEALED_FILE))).toBe(false);
  });
});

describe('a folder from before the sealed store', () => {
  it('is sealed on the first open and still starts the older build', () => {
    oldFolder();
    const secrets = openServerSecrets(dir);
    expect(secrets.get(ACCOUNT_SIGNING_KEY)).toBe(user.privateKey);
    expect(secrets.get(RELAY_KEY)).toBe(RELAY);
    expect(secrets.get(LOCAL_ADMIN_TOKEN)).toBe(ADMIN);
    oldBuildStarts();
  });

  it('keeps the plain key through registry rewrites, and reads only the sealed one', () => {
    oldFolder();
    const registry = Registry.load(dir);
    registry.setProjectFolders(user.publicKey, ['/work'], 1);
    oldBuildStarts();
    expect(Registry.load(dir).getAccountPrivateKey()).toBe(user.privateKey);
  });

  it('takes a new signing key, in both places, and stays the same account', () => {
    oldFolder();
    Registry.load(dir).replaceKeys();
    const again = Registry.load(dir);
    const key = again.getAccountPrivateKey()!;
    expect(key).not.toBe(user.privateKey);
    expect(readFileSync(join(dir, 'registry.json'), 'utf8')).toContain(key);
    expect(again.getAccount()).toMatchObject({
      accountId: user.publicKey,
      userPublicKey: loadUserIdentity(key).publicKey,
    });
    // With no plain copy to keep in step, none is made.
    removePlainServerSecrets(dir, openServerSecrets(dir));
    Registry.load(dir).replaceKeys();
    expect(readFileSync(join(dir, 'registry.json'), 'utf8')).not.toContain('userPrivateKey');
  });

  it.each([
    ['with the plain copies', true],
    ['without them', false],
  ])('killed anywhere in changing its keys, %s, starts with all old or all new', (_, plain) => {
    const outcomes: string[] = [];
    for (let finished = false; !finished; ) {
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir);
      oldFolder();
      if (!plain) removePlainServerSecrets(dir, openServerSecrets(dir));
      const registry = Registry.load(dir);
      life.left = outcomes.length;
      try {
        registry.replaceKeys();
        finished = true;
      } catch (e) {
        expect(e).toMatchObject({ message: 'killed' });
      } finally {
        life.left = null;
      }

      const again = Registry.load(dir);
      const key = again.getAccountPrivateKey()!;
      const changed = key !== user.privateKey;
      expect(again.getAccount()).toMatchObject({
        accountId: user.publicKey,
        userPublicKey: loadUserIdentity(key).publicKey,
      });
      expect(readLocalAdminToken(dir) !== ADMIN).toBe(changed);
      outcomes.push(changed ? 'new' : 'old');
    }
    // Only a death before the one sealed write leaves the old keys.
    expect(outcomes.length).toBeGreaterThan(3);
    expect(outcomes).toEqual(['old', ...outcomes.slice(1).map(() => 'new')]);
  });

  it('opens the same again and again', () => {
    oldFolder();
    openServerSecrets(dir);
    const sealed = readFileSync(join(dir, SEALED_FILE), 'utf8');
    openServerSecrets(dir);
    expect(readFileSync(join(dir, SEALED_FILE), 'utf8')).toBe(sealed);
  });

  it('refuses, naming the secret, when a plain copy changed after it was sealed', () => {
    oldFolder();
    openServerSecrets(dir);
    writeFileSync(join(dir, 'relay.key'), 'x'.repeat(43));
    expect(() => openServerSecrets(dir)).toThrow(/"relay-key" in .*relay\.key is not the one/);
    expect(() => removePlainServerSecrets(dir, openSealedStore(dir, keyStoreFor))).toThrow(
      /"relay-key"/,
    );
    expect(existsSync(join(dir, 'local-admin.token'))).toBe(true);
  });

  it('refuses when the account key in the registry is not the sealed one', () => {
    oldFolder();
    openServerSecrets(dir);
    const registry = JSON.parse(readFileSync(join(dir, 'registry.json'), 'utf8'));
    registry.account.userPrivateKey = generateUserKeypair().privateKey;
    writeFileSync(join(dir, 'registry.json'), JSON.stringify(registry));
    expect(() => Registry.load(dir)).toThrow(/"account-signing-key"/);
  });

  it('loses its plain copies only when told the older build is not coming back', () => {
    oldFolder();
    const secrets = openServerSecrets(dir);
    removePlainServerSecrets(dir, secrets);
    expect(existsSync(join(dir, 'relay.key'))).toBe(false);
    expect(existsSync(join(dir, 'local-admin.token'))).toBe(false);
    expect(readFileSync(join(dir, 'registry.json'), 'utf8')).not.toContain(user.privateKey);
    removePlainServerSecrets(dir, secrets);
    const registry = Registry.load(dir);
    expect(registry.getAccountPrivateKey()).toBe(user.privateKey);
    expect(registry.getAccount()?.accountId).toBe(user.publicKey);
    registry.setProjectFolders(user.publicKey, ['/work'], 1);
    expect(readFileSync(join(dir, 'registry.json'), 'utf8')).not.toContain('userPrivateKey');
  });

  it('refuses an account whose signing key is in neither place, and makes no key', () => {
    oldFolder();
    const registry = JSON.parse(readFileSync(join(dir, 'registry.json'), 'utf8'));
    delete registry.account.userPrivateKey;
    writeFileSync(join(dir, 'registry.json'), JSON.stringify(registry));
    expect(() => openServerSecrets(dir)).toThrow(/signing key is neither there nor sealed/);
    expect(() => Registry.load(dir)).toThrow(/signing key is neither there nor sealed/);
  });
});

describe('a release that seals, from install to kept', () => {
  /** registry.json as the build before the sealed store parses it: strict, private key required. */
  const OldRegistry = z
    .object({
      version: z.literal(1),
      account: z
        .object({
          accountId: z.string(),
          userPublicKey: z.string(),
          userPrivateKey: z.string().min(1),
          createdAt: z.number(),
        })
        .strict(),
      surfaces: z.array(z.unknown()),
      daemonKeys: z.array(z.unknown()),
    })
    .passthrough();
  const registryJson = (): unknown => JSON.parse(readFileSync(join(dir, 'registry.json'), 'utf8'));
  it('keeps the plain copies across restarts, so an earlier release can be put back', () => {
    oldFolder();
    Registry.load(dir, openServerSecrets(dir)).setProjectFolders(user.publicKey, ['/a'], 1);
    openServerSecrets(dir);
    Registry.load(dir, openServerSecrets(dir));
    expect(existsSync(join(dir, 'relay.key'))).toBe(true);
    expect(existsSync(join(dir, 'local-admin.token'))).toBe(true);
    oldBuildStarts();
    expect(OldRegistry.safeParse(registryJson()).success).toBe(true);
  });

  it('gives a secret it makes itself a plain copy, so an earlier release does not make another', () => {
    oldFolder();
    rmSync(join(dir, 'local-admin.token'));
    const made = openServerSecrets(dir).getOrCreate(LOCAL_ADMIN_TOKEN, () => 'c'.repeat(64));
    expect(readFileSync(join(dir, 'local-admin.token'), 'utf8')).toBe(made);
    expect(openServerSecrets(dir).get(LOCAL_ADMIN_TOKEN)).toBe(made);
  });

  it('refuses, naming the secret, when a plain copy changed since it was sealed', () => {
    oldFolder();
    openServerSecrets(dir);
    writeFileSync(join(dir, 'local-admin.token'), 'b'.repeat(64));
    expect(() => openServerSecrets(dir)).toThrow(/"local-admin-token" in .* is not the one/);
    expect(existsSync(join(dir, 'relay.key'))).toBe(true);
    expect(OldRegistry.safeParse(registryJson()).success).toBe(true);
  });
});

describe('interrupted', () => {
  const values = new Map<string, string | undefined>();
  const plain = (name: string, failRemove = false): PlainSecret => ({
    name,
    where: `/plain/${name}`,
    read: () => values.get(name),
    write: (value) => void values.set(name, value),
    remove: () => {
      if (failRemove) throw new Error('interrupted');
      values.delete(name);
    },
  });
  beforeEach(() => {
    values.clear();
    values.set('one', '1');
    values.set('two', '2');
  });

  it('between two seals: the rest is sealed on the next run', () => {
    const store = openSealedStore(dir, keyStoreFor);
    const failing = {
      ...store,
      set: (sealing: Record<string, string>) => {
        if ('two' in sealing) throw new Error('interrupted');
        store.set(sealing);
      },
    };
    expect(() => sealPlainSecrets(failing, [plain('one'), plain('two')])).toThrow('interrupted');
    expect(store.get('one')).toBe('1');
    expect(values.get('two')).toBe('2');
    sealPlainSecrets(store, [plain('one'), plain('two')]);
    expect(store.get('two')).toBe('2');
  });

  it('between seal and removal: both copies stand and the next run changes nothing', () => {
    const store = openSealedStore(dir, keyStoreFor);
    sealPlainSecrets(store, [plain('one'), plain('two')]);
    sealPlainSecrets(store, [plain('one'), plain('two')]);
    expect([...values.values()]).toEqual(['1', '2']);
  });

  it('between two removals: the rest is removed on the next run', () => {
    const store = openSealedStore(dir, keyStoreFor);
    sealPlainSecrets(store, [plain('one'), plain('two')]);
    expect(() => removePlainSecrets(store, [plain('one'), plain('two', true)])).toThrow(
      'interrupted',
    );
    expect([...values.keys()]).toEqual(['two']);
    removePlainSecrets(store, [plain('one'), plain('two')]);
    expect(values.size).toBe(0);
    expect(store.get('one')).toBe('1');
    expect(store.get('two')).toBe('2');
  });

  it('never removes a plain copy that is not sealed', () => {
    const store = openSealedStore(dir, keyStoreFor);
    expect(() => removePlainSecrets(store, [plain('one')])).toThrow(/not sealed yet/);
    expect(values.get('one')).toBe('1');
  });
});

describe('a new account', () => {
  it('has its signing key sealed and never in the registry', () => {
    const registry = Registry.load(dir);
    expect(registry.getAccountPrivateKey()).toBeNull();
    registry.bootstrapAccount({ keypair: user });
    expect(registry.getAccountPrivateKey()).toBe(user.privateKey);
    expect(readFileSync(join(dir, 'registry.json'), 'utf8')).not.toContain(user.privateKey);
    expect(Registry.load(dir).getAccountPrivateKey()).toBe(user.privateKey);
  });
});

describe('a move', () => {
  const storeFor = ({ accountDir }: { accountDir: string }) => memoryKeyStore(accountDir);

  it('carries the server key, and the target checks it against the sealed file', () => {
    openServerSecrets(dir).set({ a: 'one' });
    const name = sealedKeyName(dir)!;
    const keys = exportKeys(dir, '/keys', storeFor);
    expect(Object.keys(keys)).toEqual([name]);

    forgetKey(join(dir, name));
    expect(() => importKeys(dir, '/keys', {}, storeFor)).toThrow(/did not come with/);
    expect(() =>
      importKeys(dir, '/keys', { [name]: Buffer.alloc(32, 7).toString('base64') }, storeFor),
    ).toThrow(/does not decrypt/);
    expect(memoryKeyStore(join(dir, name)).get()).toBeUndefined();
    importKeys(dir, '/keys', keys, storeFor);
    expect(openServerSecrets(dir).get('a')).toBe('one');
  });
});
