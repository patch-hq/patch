import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSaved, writeSaved } from './connection.js';
import { remembered, updateCredential } from './index.js';

test('a credential the page signed in with replaces the remembered one, keeping the connection', () => {
  const dir = mkdtempSync(join(tmpdir(), 'patch-cred-'));
  writeSaved(join(dir, 'connection.json'), {
    connection: { mode: 'remote', server: 'https://p.example.com' },
    credential: 'old.old.old',
  });
  updateCredential(dir, 'new.new.new');
  assert.deepEqual(remembered(dir), {
    connection: { mode: 'remote', server: 'https://p.example.com' },
    credential: 'new.new.new',
  });
});

test('a local server keeps its own copy of the credential in step', () => {
  const dir = mkdtempSync(join(tmpdir(), 'patch-cred-'));
  const saved = { connection: { mode: 'local' as const, port: 21000 }, credential: 'old.old.old' };
  mkdirSync(join(dir, 'server'));
  writeSaved(join(dir, 'connection.json'), saved);
  writeSaved(join(dir, 'server', 'desktop.credential'), saved);
  updateCredential(dir, 'new.new.new');
  assert.equal(readSaved(join(dir, 'server', 'desktop.credential'))?.credential, 'new.new.new');
});

test('with nothing remembered there is nothing to update', () => {
  const dir = mkdtempSync(join(tmpdir(), 'patch-cred-'));
  updateCredential(dir, 'new.new.new');
  assert.equal(remembered(dir), null);
});
