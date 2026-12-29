import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createMMKV, existsMMKV } from 'react-native-mmkv';
import { __clearAllMmkv, __factoryReset, __plainTextOnDisk } from './stubs/mmkv';
import { __clearSecureStore } from './stubs/expo-secure-store';

/** The app process starts again: fresh modules over the same disk. */
async function launch() {
  vi.resetModules();
  // The whole client package has no part in this, and loading it at every launch is slow.
  vi.doMock('@patch/client', () => ({
    JOBS_CACHE_KEY: 'patch.jobsCache',
    OWNER_KEY: 'patch.owner',
    clearMediaLinks: () => undefined,
  }));
  const [credential, deviceKey, screen] = await Promise.all([
    import('../src/lib/credential'),
    import('../src/lib/deviceKey'),
    import('../src/lib/screenMode'),
  ]);
  vi.doUnmock('@patch/client');
  return { ...credential, ...deviceKey, ...screen };
}

const SEED = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8';

/** A phone whose pairing is in a plain store. */
function pairedInPlainText(): void {
  const plain = createMMKV({ id: 'patch.mobile' });
  plain.set('patch.credential.v1', 'old.jwt.sig');
  plain.set('patch.devicePrivateKey.v1', SEED);
  plain.set('patch.screenToken.v1', 'old-screen-token');
}

beforeEach(() => __factoryReset());
afterEach(() => __clearAllMmkv());

it('a copy of the storage holds no credential, device key or screen token', async () => {
  const app = await launch();
  app.saveCredential('a.jwt.sig');
  app.setScreenToken('screen-token');
  app.getOrCreateDeviceKeypair();
  expect(__plainTextOnDisk()).toEqual([]);
});

it('a paired phone stays paired, and its plain store is gone at the next launch', async () => {
  pairedInPlainText();
  for (let run = 0; run < 2; run++) {
    const app = await launch();
    expect(app.loadCredential()).toBe('old.jwt.sig');
    expect(app.getOrCreateDeviceKeypair().privateKey).toBe(SEED);
    expect(app.getScreenToken()).toBe('old-screen-token');
  }
  expect(existsMMKV('patch.mobile')).toBe(false);
});

it('a first run cut short before the key was kept copies again', async () => {
  pairedInPlainText();
  (await launch()).store();
  __clearSecureStore();
  expect((await launch()).loadCredential()).toBe('old.jwt.sig');
});

it('a lost key throws rather than starting an empty store', async () => {
  (await launch()).saveCredential('a.jwt.sig');
  (await launch()).store();
  __clearSecureStore();
  const app = await launch();
  expect(() => app.loadCredential()).toThrow(/key to Patch's storage is gone/);
});
