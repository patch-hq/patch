import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { trackedTree } from './lib/test-images.mjs';

test('an image gets tracked files as they are on disk, and nothing else', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'patch-test-images-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  const files = () => git('ls-tree', '-r', '--name-only', trackedTree(root)).trim().split('\n');
  git('init', '-q');
  git('config', 'user.name', 'test');
  git('config', 'user.email', 'test@example.com');
  for (const name of ['kept', 'edited', 'deleted']) writeFileSync(join(root, name), 'before');
  git('add', '.');
  git('commit', '-qm', 'start');
  mkdirSync(join(root, 'release'));
  writeFileSync(join(root, 'release/installer.dmg'), 'big');
  assert.deepEqual(files(), ['deleted', 'edited', 'kept']);

  writeFileSync(join(root, 'edited'), 'after');
  writeFileSync(join(root, 'added'), 'new');
  git('add', 'added');
  rmSync(join(root, 'deleted'));
  const status = git('status', '--porcelain');
  assert.deepEqual(files(), ['added', 'edited', 'kept']);
  assert.equal(git('show', `${trackedTree(root)}:edited`), 'after');
  assert.equal(git('status', '--porcelain'), status);
});

test('only the test-stack script builds what the compose file runs', () => {
  const compose = readFileSync(new URL('../docker-compose.test.yml', import.meta.url), 'utf8');
  assert.doesNotMatch(compose, /^\s+build:/m);
  assert.match(compose, /^name: patch-test$/m);
});
