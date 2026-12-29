// Identity / credential persistence tests.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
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

test('a credential with no record of its server goes to the configured one alone', () => {
  withTempPatchHome(() => {
    writeCredential(JWT, 'https://patch.example');
    rmSync(credentialServerPath());
    assert.equal(bearerToken(HERE), JWT);
    assert.throws(() => bearerToken(HERE, 'https://attacker.example'), CredentialServerError);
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
