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
  { ...SIGNED_IN, credential: null },
] as SavedConnection[]) {
  test(`${saved.connection.mode}, signed ${saved.credential ? 'in' : 'out'}: written 0600 and read back as it was`, () => {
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
  assert.ok(!readFileSync(at, 'utf8').includes(SIGNED_IN.credential!));
  // Nor does a key store other than this computer's open it.
  assert.throws(() => savedFile(at, testKeyStore()).read());
});

const ATTACKER = { mode: 'remote', server: 'https://attacker.example' };

test('a program that rewrites the saved file cannot send the credential to its own server', () => {
  const at = path();
  const keyStore = testKeyStore();
  const file = savedFile(at, keyStore);
  file.write(SIGNED_IN);
  const { sealed } = JSON.parse(readFileSync(at, 'utf8')) as { sealed: string };
  for (const text of [
    { connection: ATTACKER, sealed },
    { connection: ATTACKER, credential: 'its.own.credential' },
    // Another thing the app keeps under its seal is no credential either.
    { connection: ATTACKER, sealed: keyStore.seal('a-device-key-seed') },
  ]) {
    writeFileSync(at, JSON.stringify(text));
    assert.throws(() => file.read(), /does not describe a connection/);
  }
});

for (const [what, neverSealed, old] of [
  ['before anything was sealed', true, () => SIGNED_IN],
  [
    'while only the credential was sealed',
    false,
    (seal: (text: string) => string) => ({
      connection: SIGNED_IN.connection,
      sealed: seal(SIGNED_IN.credential!),
    }),
  ],
] as const) {
  test(`an app signed in ${what} keeps its server and its sign-in, and its file is sealed whole`, () => {
    const at = path();
    const keyStore = testKeyStore();
    writeFileSync(at, JSON.stringify(old(keyStore.seal)));
    assert.deepEqual(savedFile(at, keyStore, neverSealed).read(), SIGNED_IN);
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(at, 'utf8')) as object), ['sealed']);
    assert.deepEqual(savedFile(at, keyStore).read(), SIGNED_IN);
  });
}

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
    assert.throws(() => savedFile(at, testKeyStore(), true).read(), /saved\.json/);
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
