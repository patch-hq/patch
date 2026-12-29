// Identity / credential persistence tests.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ensureConfigDir,
  loadOrCreateIdentity,
  readIdentity,
  writeCredential,
  MissingIdentityError,
  ChatSignInError,
  CredentialServerError,
  bearerToken,
} from '../src/auth.js';
import { identityFilePath, credentialFilePath, credentialServerPath } from '../src/config.js';

function withTempPatchHome<T>(fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'patch-cli-auth-'));
  const prev = process.env.PATCH_HOME;
  process.env.PATCH_HOME = dir;
  try {
    return fn(dir);
  } finally {
    if (prev === undefined) delete process.env.PATCH_HOME;
    else process.env.PATCH_HOME = prev;
    rmSync(dir, { recursive: true, force: true });
  }
}

test('readIdentity: throws MissingIdentityError when absent', () => {
  withTempPatchHome(() => {
    ensureConfigDir();
    assert.throws(() => readIdentity(), MissingIdentityError);
  });
});

test('loadOrCreateIdentity: writes a fresh keypair and re-derives the same on next read', () => {
  withTempPatchHome(() => {
    const kp = loadOrCreateIdentity();
    assert.ok(kp.publicKey.length > 0);
    assert.ok(kp.privateKey.length > 0);
    assert.ok(existsSync(identityFilePath()));
    const kp2 = readIdentity();
    assert.equal(kp.publicKey, kp2.publicKey);
  });
});

const JWT = 'aGVhZA.e30.c2ln';
const HERE = { inChat: false, serverUrl: 'https://patch.example' };

test('writeCredential: persists and round-trips', () => {
  withTempPatchHome(() => {
    writeCredential(JWT, 'https://patch.example');
    assert.ok(existsSync(credentialFilePath()));
    assert.equal(bearerToken(HERE), JWT);
  });
});

test('a credential is given only for the server that issued it', () => {
  withTempPatchHome(() => {
    writeCredential(JWT, 'https://patch.example/');
    assert.equal(bearerToken(HERE), JWT);
    for (const other of [
      'https://attacker.example',
      'http://patch.example',
      'https://patch.example:8443',
      'https://patch.example@attacker.example',
    ])
      assert.throws(() => bearerToken(HERE, other), CredentialServerError, other);
  });
});

const THERE = { inChat: false, serverUrl: 'https://attacker.example' };

test('no other file says where the credential goes, once it is kept or has been used', () => {
  const kept: Array<() => void> = [
    () => writeCredential(JWT, 'https://patch.example'),
    // From an older CLI: with its server in a file beside it, and with none.
    () => {
      writeFileSync(credentialFilePath(), `${JWT}\n`);
      writeFileSync(credentialServerPath(), 'https://patch.example\n');
    },
    () => writeFileSync(credentialFilePath(), `${JWT}\n`),
  ];
  for (const keep of kept)
    withTempPatchHome(() => {
      keep();
      assert.throws(() => bearerToken(HERE, THERE.serverUrl), CredentialServerError);
      assert.equal(bearerToken(HERE), JWT);
      assert.ok(!existsSync(credentialServerPath()));
      writeFileSync(credentialServerPath(), `${THERE.serverUrl}\n`);
      assert.throws(() => bearerToken(THERE), CredentialServerError);
      assert.equal(bearerToken(HERE), JWT);
    });
});

test('an address given for one command does not decide whose an older credential is', () => {
  withTempPatchHome(() => {
    writeFileSync(credentialFilePath(), `${JWT}\n`);
    const prev = process.env.PATCH_SERVER_URL;
    process.env.PATCH_SERVER_URL = 'http://127.0.0.1:3970';
    try {
      assert.equal(bearerToken({ inChat: false, serverUrl: 'http://127.0.0.1:3970' }), JWT);
    } finally {
      if (prev === undefined) delete process.env.PATCH_SERVER_URL;
      else process.env.PATCH_SERVER_URL = prev;
    }
    assert.equal(bearerToken(HERE), JWT);
  });
});

test("a chat's command is never given the person's credential, for its own server or another", () => {
  withTempPatchHome(() => {
    writeCredential(JWT, 'https://patch.example');
    const chat = { ...HERE, inChat: true };
    assert.throws(() => bearerToken(chat), ChatSignInError);
    assert.throws(() => bearerToken(chat, 'https://attacker.example'), ChatSignInError);
  });
});
