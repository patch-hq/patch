import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testKeyStore } from '../test-key-store.js';
import { originOf, savedFile, type SavedConnection } from './connection.js';

const path = () => join(mkdtempSync(join(tmpdir(), 'patch-conn-')), 'saved.json');
const RELAY = { url: 'wss://relay.example.com', channel: 'c', serverKey: 'k' };
const SIGNED_IN: SavedConnection = {
  connection: { mode: 'relay', relay: RELAY, port: 41235 },
  credential: 'header.payload.signature',
};

test('a first run has nothing saved', () => {
  assert.equal(savedFile(path(), testKeyStore()).read(), null);
});

for (const saved of [
  { connection: { mode: 'local', port: 41234 }, credential: 'a.b.c' },
  { connection: { mode: 'remote', server: 'https://patch.example.com' }, credential: 'a.b.c' },
  SIGNED_IN,
] as SavedConnection[]) {
  test(`${saved.connection.mode}: written 0600 and read back as it was`, () => {
    const at = path();
    const file = savedFile(at, testKeyStore());
    file.write(saved);
    assert.equal(statSync(at).mode & 0o777, 0o600);
    assert.deepEqual(file.read(), saved);
  });
}

test('an agent that reads the saved file does not find the credential in it', () => {
  const at = path();
  savedFile(at, testKeyStore()).write(SIGNED_IN);
  assert.ok(!readFileSync(at, 'utf8').includes(SIGNED_IN.credential));
  // Nor does a key store other than this computer's open it.
  assert.throws(() => savedFile(at, testKeyStore()).read());
});

test('an app signed in before credentials were sealed stays signed in, and its plain file goes', () => {
  const at = path();
  writeFileSync(at, JSON.stringify(SIGNED_IN));
  const file = savedFile(at, testKeyStore());
  assert.deepEqual(file.read(), SIGNED_IN);
  assert.ok(!readFileSync(at, 'utf8').includes(SIGNED_IN.credential));
  assert.deepEqual(file.read(), SIGNED_IN);
});

test('a file that is not a connection is an error naming the file, never a silent fresh start', () => {
  const at = path();
  for (const text of [
    '{"connection":{"mode":"wat"},"credential":"x"}',
    'not json',
    '{"connection":{"mode":"local","port":0},"credential":"x"}',
    '{"connection":{"mode":"remote","server":"ftp://x"},"credential":"x"}',
    '{"connection":{"mode":"local","port":1234},"credential":""}',
  ]) {
    writeFileSync(at, text);
    assert.throws(() => savedFile(at, testKeyStore()).read(), /saved\.json/);
  }
});

test('the origin the window loads: this host for local and relayed, the server for remote', () => {
  assert.equal(originOf({ mode: 'local', port: 41234 }), 'http://127.0.0.1:41234');
  assert.equal(originOf({ mode: 'relay', relay: RELAY, port: 41235 }), 'http://127.0.0.1:41235');
  assert.equal(
    originOf({ mode: 'remote', server: 'https://patch.example.com/' }),
    'https://patch.example.com',
  );
});
