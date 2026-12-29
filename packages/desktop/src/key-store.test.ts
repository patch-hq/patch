import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPublicKey, verify } from 'node:crypto';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isSeed, keepSeed, newSeed, readDeviceKey } from './device-key';
import { osKeyStore } from './key-store';
import { testKeyStore } from './test-key-store';

type Backend = ReturnType<Parameters<typeof osKeyStore>[0]['getSelectedStorageBackend']>;
const system = (available: boolean, backend: Backend = 'gnome_libsecret') => ({
  isEncryptionAvailable: () => available,
  getSelectedStorageBackend: () => backend,
  encryptString: (s: string) => Buffer.from(s),
  decryptString: (b: Buffer): string => {
    throw new Error(`cannot open ${b.length} bytes`);
  },
});

test('a Linux whose only store is a fixed password is one with no key store', () => {
  for (const backend of ['basic_text', 'unknown'] as const) {
    assert.throws(() => osKeyStore(system(true, backend), 'linux'), /GNOME Keyring or KWallet/);
  }
  assert.throws(() => osKeyStore(system(false), 'linux'), /GNOME Keyring or KWallet/);
  for (const backend of ['gnome_libsecret', 'kwallet6'] as const) {
    assert.ok(osKeyStore(system(true, backend), 'linux'));
  }
});

test('a keychain that cannot be opened stops the app, in words', () => {
  assert.throws(() => osKeyStore(system(false), 'darwin'), /Unlock your login keychain/);
});

test('a sign-in the key store will not open is an error naming the file', () => {
  const store = osKeyStore(system(true), 'darwin');
  assert.throws(() => store.open('AAAA', '/data/the-file'), /delete \/data\/the-file/);
});

test('the device key kept is the one given, signs as it did, and its file does not hold it', () => {
  // RFC 8032 § 7.1, test 1.
  const seed = Buffer.from(
    '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60',
    'hex',
  ).toString('base64url');
  const file = join(mkdtempSync(join(tmpdir(), 'patch-key-')), 'k');
  const store = testKeyStore();
  keepSeed(file, seed, store);
  assert.ok(!readFileSync(file, 'utf8').includes(seed));
  assert.equal(statSync(file).mode & 0o777, 0o600);

  const key = readDeviceKey(file, store);
  assert.equal(
    Buffer.from(key.publicKey, 'base64url').toString('hex'),
    'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a',
  );
  const pub = createPublicKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: key.publicKey },
    format: 'jwk',
  });
  assert.ok(verify(null, Buffer.from('hello'), pub, Buffer.from(key.sign('hello'), 'base64url')));
});

test('a new key is a whole one, and what is not a key is told apart', () => {
  assert.ok(isSeed(newSeed()));
  for (const text of [undefined, '', 'indexeddb', 'x'.repeat(44)]) assert.ok(!isSeed(text));
});
