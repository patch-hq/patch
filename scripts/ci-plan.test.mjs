import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buckets, forcesAll, reachesBrowser, slices } from './ci-plan.mjs';

test('a change inside one package is left to turbo', () => {
  assert.equal(forcesAll(['packages/web/src/App.tsx', 'apps/mobile/app/index.tsx']), false);
});

test('documentation alone forces nothing', () => {
  assert.equal(
    forcesAll(['spec/19-testing.md', 'docs/x.md', 'design/a/b.html', 'deploy.md']),
    false,
  );
});

test('a lockfile, root config, script or workflow change runs every package', () => {
  for (const f of [
    'pnpm-lock.yaml',
    'package.json',
    'tsconfig.base.json',
    'vitest.config.ts',
    'turbo.json',
    '.nvmrc',
    'scripts/verify.mjs',
    '.github/workflows/test.yml',
  ]) {
    assert.equal(forcesAll(['packages/web/src/a.ts', f]), true, f);
  }
});

test('a diff that can reach the SPA runs the browser layer', () => {
  assert.equal(reachesBrowser(['packages/server/src/app.ts']), true);
  assert.equal(reachesBrowser(['pnpm-lock.yaml']), true);
});

test('a diff the SPA cannot see skips the browser layer', () => {
  assert.equal(reachesBrowser(['apps/mobile/src/a.ts', 'packages/auth/src/a.ts']), false);
  assert.equal(reachesBrowser(['docs/x.md']), false);
});

test('a big suite gets runners of its own, the rest share one', () => {
  assert.deepEqual(
    buckets(['@patch/wire', '@patch/web', '@patch/server', '@patch/auth']).map((b) => [
      b.name,
      b.packages,
    ]),
    [
      ['server', '@patch/server'],
      ['web', '@patch/web'],
      ['rest', '@patch/auth,@patch/wire'],
    ],
  );
});

test('nothing affected is no buckets', () => {
  assert.deepEqual(buckets([]), []);
});

test('a PR runs the cheap layers and its unit buckets, no browser layer', () => {
  const s = slices(['@patch/auth'], { browser: false });
  assert.deepEqual(
    s.map((x) => [x.name, x.layers, x.packages]),
    [
      ['checks', 'lint,types,mock,personal,scripts', ''],
      ['unit rest', 'unit', '@patch/auth'],
    ],
  );
});

test('a docs-only PR still runs the cheap layers', () => {
  assert.deepEqual(
    slices([], { browser: false }).map((x) => x.name),
    ['checks'],
  );
});

test('the browser shards come first, so they take the first free runners', () => {
  const s = slices(['@patch/auth'], { browser: true });
  const firstOther = s.findIndex((x) => x.layers !== 'browser');
  assert.ok(firstOther > 0);
  assert.ok(s.slice(firstOther).every((x) => x.layers !== 'browser'));
});

test('main covers every verify layer, the browser layer in shards', () => {
  const s = slices(['@patch/host', '@patch/web', '@patch/wire'], { browser: true });
  const layers = new Set(s.flatMap((x) => x.layers.split(',')));
  assert.deepEqual([...layers].sort(), [
    'browser',
    'lint',
    'mock',
    'personal',
    'scripts',
    'types',
    'unit',
  ]);
});

test('a split suite covers every shard once, and nothing else in the slice', () => {
  const server = slices(['@patch/server', '@patch/auth'], { browser: false }).filter(
    (x) => x.packages === '@patch/server',
  );
  const n = server.length;
  assert.ok(n > 1);
  assert.deepEqual(
    server.map((x) => x.unitShard),
    Array.from({ length: n }, (_, i) => `${i + 1}/${n}`),
  );
});
