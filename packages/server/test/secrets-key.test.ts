import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encrypt } from '../src/secrets-key/crypto.js';
import { checkKeyDir } from '../src/secrets-key/key-dir.js';
import { keychainStore, KEYCHAIN_SERVICE } from '../src/secrets-key/keychain.js';
import { CommandFailed, KeyStoreError, type Run } from '../src/secrets-key/store.js';
import { systemdCredsStore } from '../src/secrets-key/systemd-creds.js';
import { memoryKeyStore } from './helpers/key-store.js';

// The setup file replaces the platform key store for every test; these tests are about the real one.
const real = await vi.importActual<typeof import('../src/secrets-key/index.js')>(
  '../src/secrets-key/index.js',
);

const KEY = randomBytes(32);

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'patch-secrets-key-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('the Keychain backend', () => {
  /** A Keychain that holds items by account, answering the way `security` does. */
  const fakeSecurity = () => {
    const items = new Map<string, string>();
    const calls: string[][] = [];
    const run: Run = (cmd, argv, input) => {
      expect(cmd).toBe('security');
      // A write is one command on stdin (`security -i`), each value quoted.
      const args =
        argv[0] === '-i'
          ? input!
              .trim()
              .split(' ')
              .map((a) => a.replace(/^"|"$/g, ''))
          : argv;
      calls.push(argv[0] === '-i' ? ['-i', ...args] : args);
      const account = args[args.indexOf('-a') + 1]!;
      expect(args[args.indexOf('-s') + 1]).toBe(KEYCHAIN_SERVICE);
      if (args[0] === 'add-generic-password') {
        items.set(account, Buffer.from(args[args.indexOf('-X') + 1]!, 'hex').toString('utf8'));
        return '';
      }
      const found = items.get(account);
      if (found === undefined) throw new CommandFailed(44, 'The specified item could not be found');
      return `${found}\n`;
    };
    return { run, items, calls };
  };

  it('stores a key under the service and the account folder, and reads it back', () => {
    const { run, items } = fakeSecurity();
    const store = keychainStore('main', run);
    expect(store.get()).toBeUndefined();
    store.set(KEY);
    expect(items.get('main')).toBe(KEY.toString('base64'));
    expect(store.get()).toEqual(KEY);
    expect(keychainStore('other', run).get()).toBeUndefined();
  });

  it('updates the item when one is already there', () => {
    const { run, calls } = fakeSecurity();
    keychainStore('main', run).set(KEY);
    expect(calls[0]).toContain('-U');
  });

  it('never puts the key on a command line, and says so when the Keychain did not keep it', () => {
    const argv: string[][] = [];
    const run: Run = (_cmd, args) => {
      argv.push(args);
      if (args[0] === '-i') return '';
      throw new CommandFailed(44, 'The specified item could not be found');
    };
    expect(() => keychainStore('main', run).set(KEY)).toThrow(/did not keep/);
    expect(argv.flat().join(' ')).not.toContain(KEY.toString('base64'));
  });

  it('says so when there is no Keychain tool', () => {
    const run: Run = () => {
      throw new CommandFailed('ENOENT', '');
    };
    expect(() => keychainStore('main', run).get()).toThrow(/no Keychain tool/);
    expect(() => keychainStore('main', run).set(KEY)).toThrow(/no Keychain tool/);
  });

  it('says so when the Keychain would not give the key up or keep it, and is not mistaken for "no key"', () => {
    const run: Run = () => {
      throw new CommandFailed(36, 'User interaction is not allowed.');
    };
    expect(() => keychainStore('main', run).get()).toThrow(
      /would not give up Patch's key: User interaction/,
    );
    expect(() => keychainStore('main', run).set(KEY)).toThrow(/would not keep Patch's key/);
  });

  it('does not take what it reads for a key when it is not one', () => {
    const run: Run = () => 'bm90IGEga2V5\n';
    expect(() => keychainStore('main', run).get()).toThrow(KeyStoreError);
  });
});

describe('the systemd credentials backend', () => {
  /** `systemd-creds`: encrypt wraps the text, decrypt unwraps it, and both name the credential. */
  const fakeCreds = (version = 257) => {
    const calls: string[][] = [];
    const run: Run = (cmd, args, input) => {
      expect(cmd).toBe('systemd-creds');
      calls.push(args);
      if (args[0] === '--version') return `systemd ${version} (${version}.1-1)\n+PAM +AUDIT\n`;
      expect(args.slice(0, 2)).toEqual(['--user', args[1]]);
      expect(args).toContain('--name=patch-secrets-key');
      return args[1] === 'encrypt' ? `wrapped:${input}` : input!.replace(/^wrapped:/, '');
    };
    return { run, calls };
  };

  it('keeps one credential file per account outside the data folder, and reads it back', () => {
    const keys = join(dir, 'keys');
    const { run } = fakeCreds();
    const store = systemdCredsStore('main', keys, run);
    expect(store.get()).toBeUndefined();
    store.set(KEY);
    expect(readFileSync(join(keys, 'main.cred'), 'utf8')).toBe(`wrapped:${KEY.toString('base64')}`);
    expect(readFileSync(join(keys, 'main.cred'), 'utf8')).not.toContain(KEY.toString('hex'));
    expect(store.get()).toEqual(KEY);
    expect(systemdCredsStore('other', keys, run).get()).toBeUndefined();
  });

  it('refuses below systemd 256, for reading and for keeping', () => {
    const { run } = fakeCreds(255);
    const store = systemdCredsStore('main', join(dir, 'keys'), run);
    const message = /Linux is too old to keep Patch's keys safe \(needs systemd 256 or newer\)/;
    expect(() => store.get()).toThrow(message);
    expect(() => store.set(KEY)).toThrow(message);
    expect(existsSync(join(dir, 'keys'))).toBe(false);
  });

  it('refuses when systemd-creds is not installed', () => {
    const run: Run = () => {
      throw new CommandFailed('ENOENT', '');
    };
    expect(() => systemdCredsStore('main', join(dir, 'keys'), run).set(KEY)).toThrow(
      /no systemd-creds/,
    );
  });

  it('says so when systemd-creds is there but will not work for this user', () => {
    const run: Run = (_cmd, args) => {
      if (args[0] === '--version') return 'systemd 257 (257.1)\n';
      throw new CommandFailed(1, 'Failed to determine user credential key');
    };
    expect(() => systemdCredsStore('main', join(dir, 'keys'), run).set(KEY)).toThrow(
      /could not encrypt Patch's key: Failed to determine/,
    );
  });

  it('asks which systemd it is only once', () => {
    const { run, calls } = fakeCreds();
    const store = systemdCredsStore('main', join(dir, 'keys'), run);
    store.set(KEY);
    store.get();
    expect(calls.filter((a) => a[0] === '--version')).toHaveLength(1);
  });
});

describe('choosing the backend', () => {
  const spot = {
    accountDir: join('/data', 'accounts', 'main'),
    dataDir: '/data',
    keysDir: '/home/keys',
    keyDir: undefined,
  };

  it('uses the Keychain on a Mac and systemd credentials on Linux', () => {
    const seen: string[] = [];
    const run: Run = (cmd) => {
      seen.push(cmd);
      throw new CommandFailed(44, '');
    };
    real.platformKeyStore({ ...spot, platform: 'darwin', run }).get();
    expect(() => real.platformKeyStore({ ...spot, platform: 'linux', run }).get()).toThrow();
    expect(seen).toEqual(['security', 'systemd-creds']);
  });

  it('refuses on any other platform', () => {
    const store = real.platformKeyStore({ ...spot, platform: 'win32' });
    expect(() => store.get()).toThrow(/can't keep its keys safe on this kind of computer/);
    expect(() => store.set(KEY)).toThrow(/win32/);
  });
});

describe('a machine with no key store', () => {
  const none: Run = () => {
    throw new CommandFailed('ENOENT', '');
  };
  const old: Run = () => 'systemd 255 (255.4-1ubuntu8)\n';
  const noSession: Run = (_cmd, args) => {
    if (args[0] === '--version') return 'systemd 257 (257.1-1)\n';
    throw new CommandFailed(1, 'Failed to connect to bus');
  };
  const at = (run: Run) => ({
    dataDir: '/data',
    keysDir: '/home/keys',
    keyDir: undefined,
    platform: 'linux' as const,
    run,
  });

  it('refuses, naming PATCH_KEY_DIR as what to provide, and never picks a folder itself', () => {
    for (const run of [none, old, noSession]) {
      expect(() => real.usableKeyStore(at(run))).toThrow(KeyStoreError);
      expect(() => real.usableKeyStore(at(run))).toThrow(/set PATCH_KEY_DIR to a folder outside/);
    }
    expect(() =>
      real.platformKeyStore({ ...at(old), accountDir: '/data/accounts/main' }).set(KEY),
    ).toThrow(/set PATCH_KEY_DIR/);
    expect(() => real.usableKeyStore({ ...at(none), platform: 'win32' })).toThrow(
      /set PATCH_KEY_DIR/,
    );
  });

  it('says which store a machine that has one uses', () => {
    const creds: Run = (_cmd, args, input) =>
      args[0] === '--version'
        ? 'systemd 257 (257.1-1)\n'
        : args[1] === 'encrypt'
          ? `wrapped:${input}`
          : input!.replace(/^wrapped:/, '');
    expect(real.usableKeyStore(at(creds))).toBe('systemd user credentials');
    expect(real.usableKeyStore({ ...at(none), platform: 'darwin' })).toBe('the Keychain');
  });
});

describe('the key folder the operator names (PATCH_KEY_DIR)', () => {
  let data: string;
  let keys: string;
  beforeEach(() => {
    data = join(dir, 'data');
    keys = join(dir, 'keys');
    mkdirSync(data);
    mkdirSync(keys, { mode: 0o700 });
  });
  const never: Run = (cmd) => {
    throw new Error(`asked ${cmd}`);
  };
  const spot = (keyDir: string, platform: NodeJS.Platform = 'linux') => ({
    accountDir: join(data, 'accounts', 'main'),
    dataDir: data,
    keysDir: '/home/keys',
    keyDir,
    platform,
    run: never,
  });

  it('is the store when set, whatever the platform has, with each key an owner-only file', () => {
    for (const platform of ['linux', 'darwin'] as const) {
      const store = real.platformKeyStore(spot(keys, platform));
      store.set(KEY);
      expect(store.get()).toEqual(KEY);
    }
    expect(statSync(join(keys, 'main.key')).mode & 0o777).toBe(0o600);
    expect(readdirSync(keys)).toEqual(['main.key']);
    expect(real.platformKeyStore({ ...spot(keys), accountDir: join(data, 'other') }).get()).toBe(
      undefined,
    );
    expect(real.usableKeyStore(spot(keys))).toContain('PATCH_KEY_DIR');
  });

  it('comes from the environment when the caller names none', () => {
    vi.stubEnv('PATCH_KEY_DIR', keys);
    try {
      const { keyDir: _unset, ...fromEnv } = spot(keys);
      real.platformKeyStore(fromEnv).set(KEY);
      expect(existsSync(join(keys, 'main.key'))).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('is refused inside the data folder, through a link too', () => {
    const inside = join(data, 'keys');
    mkdirSync(inside, { mode: 0o700 });
    expect(() => real.platformKeyStore(spot(inside))).toThrow(/inside the data folder/);
    expect(() => real.platformKeyStore(spot(data))).toThrow(/inside the data folder/);
    const link = join(dir, 'link');
    symlinkSync(inside, link);
    expect(() => real.platformKeyStore(spot(link))).toThrow(/inside the data folder/);
    expect(() => real.usableKeyStore(spot(link))).toThrow(KeyStoreError);
  });

  it('is refused when it does not exist or is not a folder', () => {
    expect(() => real.platformKeyStore(spot(join(dir, 'nowhere')))).toThrow(/does not exist/);
    const file = join(dir, 'file');
    writeFileSync(file, '');
    expect(() => real.platformKeyStore(spot(file))).toThrow(/not a folder/);
  });

  it('is refused when others can open it', () => {
    for (const mode of [0o750, 0o705, 0o755]) {
      chmodSync(keys, mode);
      expect(() => real.platformKeyStore(spot(keys))).toThrow(/others can open it \(mode 7/);
    }
  });

  it("is refused when it is not the server user's", () => {
    expect(() => checkKeyDir(keys, data, (process.getuid?.() ?? 0) + 1)).toThrow(
      /not owned by the user the server runs as/,
    );
  });

  it('refuses a file that is not a key', () => {
    writeFileSync(join(keys, 'main.key'), 'nope');
    expect(() => real.platformKeyStore(spot(keys)).get()).toThrow(KeyStoreError);
  });
});

describe('a key for a fresh account', () => {
  it('is made straight into the store, with nothing written to the data folder', () => {
    const accountDir = join(dir, 'accounts', 'main');
    mkdirSync(accountDir, { recursive: true });
    const held: Buffer[] = [];
    const store = { get: () => held[0], set: (k: Buffer) => void held.push(k) };
    const key = real.obtainKey(store, accountDir);
    expect(key).toHaveLength(32);
    expect(held).toEqual([key]);
    expect(real.obtainKey(store, accountDir)).toEqual(key);
    expect(existsSync(join(accountDir, 'secrets.key'))).toBe(false);
  });
});

describe('carrying keys for a move', () => {
  const lockedAccount = (folder: string, key: Buffer): string => {
    const accountDir = join(dir, 'accounts', folder);
    mkdirSync(accountDir, { recursive: true });
    writeFileSync(join(accountDir, 'secrets.json'), encrypt(key, JSON.stringify({})));
    return accountDir;
  };
  const storeFor = ({ accountDir }: { accountDir: string }) => memoryKeyStore(accountDir);

  it('exports the key of every account folder that has one', () => {
    const a = lockedAccount('a', KEY);
    lockedAccount('b', randomBytes(32));
    memoryKeyStore(a).set(KEY);
    expect(real.exportKeys(dir, '/keys', storeFor)).toEqual({ a: KEY.toString('base64') });
    expect(real.exportKeys(join(dir, 'nowhere'), '/keys', storeFor)).toEqual({});
  });

  it('imports a key that decrypts the secrets, and stores it', () => {
    const accountDir = lockedAccount('c', KEY);
    real.importKeys(dir, '/keys', { c: KEY.toString('base64') }, storeFor);
    expect(memoryKeyStore(accountDir).get()).toEqual(KEY);
  });

  it('stores nothing, for any account, when one key does not decrypt its secrets', () => {
    const good = lockedAccount('d', KEY);
    const bad = lockedAccount('e', randomBytes(32));
    expect(() =>
      real.importKeys(
        dir,
        '/keys',
        { d: KEY.toString('base64'), e: KEY.toString('base64') },
        storeFor,
      ),
    ).toThrow(/does not decrypt/);
    expect(memoryKeyStore(good).get()).toBeUndefined();
    expect(memoryKeyStore(bad).get()).toBeUndefined();
  });

  it('fails when the store does not give back what it was given', () => {
    lockedAccount('f', KEY);
    expect(() =>
      real.importKeys(dir, '/keys', { f: KEY.toString('base64') }, () => ({
        get: () => undefined,
        set: () => undefined,
      })),
    ).toThrow(/did not read back the same/);
  });
});
