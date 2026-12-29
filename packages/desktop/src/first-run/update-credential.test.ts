import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testKeyStore } from '../test-key-store.js';
import { savedFile, type SavedConnection } from './connection.js';
import { provesRequest } from '@patch/auth';
import { DEVICE_PROOF_HEADER } from '@patch/wire';
import { deviceKeyFile, keepSeed, newSeed, readDeviceKey } from '../device-key.js';
import { remembered, signedInHeaders, updateCredential } from './index.js';

const keyStore = testKeyStore();
const LOCAL: SavedConnection = {
  connection: { mode: 'local', port: 21000 },
  credential: 'old.old.old',
};
const REMOTE: SavedConnection = {
  connection: { mode: 'remote', server: 'https://p.example.com' },
  credential: 'old.old.old',
};
let dir: string;
const main = () => join(dir, 'connection.json');
const local = () => join(dir, 'server', 'desktop.credential');

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'patch-cred-'));
  mkdirSync(join(dir, 'server'));
});

test('a credential the page signed in with replaces the remembered one, keeping the connection', () => {
  savedFile(main(), keyStore).write(REMOTE);
  updateCredential(dir, keyStore, 'new.new.new');
  assert.deepEqual(remembered(dir, keyStore), { ...REMOTE, credential: 'new.new.new' });
});

test('a local server keeps its own copy of the credential in step', () => {
  savedFile(main(), keyStore).write(LOCAL);
  savedFile(local(), keyStore).write(LOCAL);
  updateCredential(dir, keyStore, 'new.new.new');
  assert.equal(savedFile(local(), keyStore).read()?.credential, 'new.new.new');
});

test('the sign-in kept for this computer’s own server is not replaced by another server’s', () => {
  savedFile(main(), keyStore).write(REMOTE);
  savedFile(local(), keyStore).write(LOCAL);
  updateCredential(dir, keyStore, 'new.new.new');
  assert.deepEqual(savedFile(local(), keyStore).read(), LOCAL);
});

test('the first launch leaves neither file with a credential an agent can read', () => {
  writeFileSync(main(), JSON.stringify(REMOTE));
  writeFileSync(local(), JSON.stringify(LOCAL));
  assert.deepEqual(remembered(dir, keyStore), REMOTE);
  for (const file of [main(), local()]) assert.ok(!readFileSync(file, 'utf8').includes('old.old'));
  assert.deepEqual(savedFile(local(), keyStore).read(), LOCAL);
});

test('the app’s own calls carry its device key’s proof, once it has a key', () => {
  assert.deepEqual(signedInHeaders(dir, keyStore, 'c.c.c'), { authorization: 'Bearer c.c.c' });
  keepSeed(deviceKeyFile(dir), newSeed(), keyStore);
  const { publicKey } = readDeviceKey(deviceKeyFile(dir), keyStore);
  const proof = signedInHeaders(dir, keyStore, 'c.c.c')[DEVICE_PROOF_HEADER]!;
  const now = Math.floor(Date.now() / 1000);
  assert.ok(provesRequest(publicKey, 'c.c.c', proof, now));
  assert.ok(!provesRequest(publicKey, 'another', proof, now));
});

test('signing out leaves the server remembered and no credential for the next launch', () => {
  for (const at of [main(), local()]) savedFile(at, keyStore).write(LOCAL);
  updateCredential(dir, keyStore, null);
  const signedOut = { ...LOCAL, credential: null };
  assert.deepEqual(remembered(dir, keyStore), signedOut);
  assert.deepEqual(savedFile(local(), keyStore).read(), signedOut);
});

test('with nothing remembered there is nothing to update', () => {
  updateCredential(dir, keyStore, 'new.new.new');
  assert.equal(remembered(dir, keyStore), null);
});
