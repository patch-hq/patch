import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  PR_LANES,
  allSlices,
  browserSlices,
  buckets,
  forcesAll,
  inLanes,
  prSlices,
} from './ci-plan.mjs';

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
  const s = prSlices(['@patch/auth']);
  assert.deepEqual(
    s.map((x) => [x.name, x.layers, x.packages]),
    [
      ['unit rest', 'unit', '@patch/auth'],
      ['checks', 'lint,types,mock,personal,scripts', ''],
    ],
  );
});

test('two PR runs in a row share no lane, and every lane is a real one', () => {
  const slices = Array.from({ length: 6 }, (_, i) => ({ name: `s${i}` }));
  const lanes = (run) => inLanes(slices, run).map((s) => s.lane);
  assert.equal(new Set([...lanes(41), ...lanes(42)]).size, PR_LANES);
  for (const lane of [...lanes(41), ...lanes(42)]) assert.ok(lane >= 0 && lane < PR_LANES);
});

test('a docs-only PR still runs the cheap layers', () => {
  assert.deepEqual(
    prSlices([]).map((x) => x.name),
    ['checks'],
  );
});

test('the suites on the longest runners take the first free ones', () => {
  const names = allSlices(['@patch/auth', '@patch/host', '@patch/server']).map((x) => x.name);
  assert.match(names[0], /^unit server/);
  assert.equal(names.at(-1), 'checks');
});

test('a browser run and a PR run together are the whole gate', () => {
  const packages = ['@patch/host', '@patch/web', '@patch/wire'];
  const names = (slices) => slices.map((x) => x.name).sort();
  assert.deepEqual(names([...prSlices(packages), ...browserSlices()]), names(allSlices(packages)));
});

test('main covers every verify layer, the browser layer in shards', () => {
  const s = allSlices(['@patch/host', '@patch/web', '@patch/wire']);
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

test('a suite on one runner still names its shard, so its failed files can run alone', () => {
  const s = prSlices(['@patch/host', '@patch/mobile', '@patch/wire']);
  assert.deepEqual(
    s.map((x) => [x.name, x.packages, x.unitShard]),
    [
      ['unit host', '@patch/host', '1/1'],
      ['unit rest', '@patch/mobile,@patch/wire', ''],
      ['checks', '', ''],
    ],
  );
});

test('a PR that reaches every package takes six runners', () => {
  const all = ['host', 'server', 'web', 'mobile', 'wire', 'auth'].map((p) => `@patch/${p}`);
  assert.equal(prSlices(all).length, 6);
});

test('a split suite covers every shard once, and nothing else in the slice', () => {
  const server = prSlices(['@patch/server', '@patch/auth']).filter(
    (x) => x.packages === '@patch/server',
  );
  const n = server.length;
  assert.ok(n > 1);
  assert.deepEqual(
    server.map((x) => x.unitShard),
    Array.from({ length: n }, (_, i) => `${i + 1}/${n}`),
  );
});
