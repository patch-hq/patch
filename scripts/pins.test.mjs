// Run: node --test scripts/pins.test.mjs
// What a build fetches from elsewhere is named by its hash, or by an exact version.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const root = new URL('..', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const node = read('.nvmrc').trim();

test('the package manager is pinned by hash', () => {
  assert.match(
    JSON.parse(read('package.json')).packageManager,
    /^pnpm@\d+\.\d+\.\d+\+sha512\.[0-9a-f]{128}$/,
  );
});

test('every package in the lockfile has a hash', () => {
  const resolved = read('pnpm-lock.yaml').match(/^    resolution: .*/gm);
  assert.ok(resolved.length > 1000);
  assert.deepEqual(
    resolved.filter((line) => !/\bintegrity: sha512-/.test(line)),
    [],
  );
});

test('CI runs one exact Node', () => {
  assert.match(node, /^\d+\.\d+\.\d+$/);
  const named = execFileSync('git', ['grep', '-hE', 'node-version(-file)?:', '--', '.github'], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.deepEqual([...new Set(named.trim().split(/\s*\n\s*/))], ['node-version-file: .nvmrc']);
});

test('every image is built from images pinned by digest, on the Node CI runs', () => {
  const files = execFileSync('git', ['ls-files', '*Dockerfile*'], { cwd: root, encoding: 'utf8' });
  for (const file of files.trim().split('\n')) {
    const text = read(file);
    const stages = [...text.matchAll(/^FROM \S+ AS (\S+)/gm)].map((m) => m[1]);
    const images = [...text.matchAll(/^(?:FROM |COPY --from=)(\S+)/gm)]
      .map((m) => m[1])
      .filter((image) => !stages.includes(image));
    assert.ok(images.length > 0, file);
    for (const image of images) {
      assert.match(image, /:[\w.-]+@sha256:[0-9a-f]{64}$/, file);
      if (image.startsWith('node:')) assert.ok(image.startsWith(`node:${node}-`), image);
    }
    assert.doesNotMatch(text, /\| sh\b|corepack prepare/, file);
  }
});
