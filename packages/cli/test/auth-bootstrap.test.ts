// `patch auth bootstrap` — the first-run account + credential (spec/10 § Auth).
//
// This was broken outright: it POSTed `{userPublicKey}` from a locally
// generated ACCOUNT keypair, but the server owns the account keypair itself
// (`generateUserKeypair()` server-side) and its schema is strict — so every
// bootstrap failed with `{"error":"invalid body"}`. The documented first step
// of bringing an account up could not work for anyone.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const SRC = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'commands', 'auth.ts'),
  'utf8',
);

test('bootstrap sends the shape the server actually accepts', () => {
  // AccountBootstrapBody is `.strict()` — an extra or renamed key is a 400.
  assert.match(SRC, /clientType: 'surface-cli'/, 'names its client type');
  assert.match(SRC, /devicePublicKey: kp\.publicKey/, 'sends the DEVICE public key');
  assert.doesNotMatch(SRC, /body: \{[^}]*userPublicKey/, 'the strict schema rejects userPublicKey');
});

test('bootstrap presents the server’s local secret, and stops without one', () => {
  assert.match(SRC, /process\.env\['PATCH_LOCAL_SECRET'\]/);
  assert.match(
    SRC,
    /askLocalServer<[^(]*>\(dataDir, '\/api\/auth\/account', \{\s+headers: \{ 'x-patch-local-admin': localSecret \}/,
    'the secret goes to the server’s own socket, never to a port',
  );
  assert.match(SRC, /if \(!localSecret\) \{\s+throw new Error/);
  assert.match(
    SRC,
    /if \(!isThisMachine\(serverUrl\)\) \{\s+throw new Error/,
    'the sign-in is kept for an address on this machine',
  );
});

test('bootstrap uses the credential the SERVER issued, not one it minted itself', () => {
  assert.match(SRC, /const jwt = resp\.credential/, 'takes the server-issued credential');
  assert.match(
    SRC,
    /userPublicKey: resp\.account\.userPublicKey/,
    'verifies against the account key the server holds',
  );
});

test('bootstrap reports the account id, not this device key', () => {
  assert.match(SRC, /accountId: resp\.account\.accountId/);
});

test('bootstrap never replaces a damaged identity key with a new one', async () => {
  // Any read error was taken as "no identity" and a fresh key written over it.
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'patch-cli-identity-'));
  const prev = process.env['PATCH_HOME'];
  process.env['PATCH_HOME'] = dir;
  try {
    writeFileSync(join(dir, 'identity.key'), 'not a key\n');
    const { loadOrCreateIdentity } = await import('../src/auth.js');
    assert.throws(() => loadOrCreateIdentity());
    assert.equal(readFileSync(join(dir, 'identity.key'), 'utf8'), 'not a key\n');
    assert.match(SRC, /const kp = loadOrCreateIdentity\(\);/);
  } finally {
    if (prev === undefined) delete process.env['PATCH_HOME'];
    else process.env['PATCH_HOME'] = prev;
  }
});
