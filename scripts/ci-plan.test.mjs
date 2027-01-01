import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  CHECKS,
  PR_LANES,
  WIDE,
  allSlices,
  browserSlices,
  buckets,
  changedSpecSlices,
  inLanes,
  prSlices,
  roomToSpread,
} from './ci-plan.mjs';
import { buildGraph } from './affected-tests.mjs';

const SIZES = {
  '@patch/server': 340,
  '@patch/web': 420,
  '@patch/host': 500,
  '@patch/mobile': 380,
  '@patch/client': 160,
};
const NONE = Object.fromEntries(Object.keys(SIZES).map((suite) => [suite, []]));
const ALL = {
  '@patch/server': 'all',
  '@patch/web': 'all',
  '@patch/host': 'all',
  '@patch/mobile': 'all',
  '@patch/client': 'all',
};
const files = (n) => Array.from({ length: n }, (_, i) => `test/${i}.test.ts`);
const names = (slices) => slices.map((x) => x.name);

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

test('a docs-only PR runs the cheap layers alone', () => {
  assert.deepEqual(names(prSlices(NONE, SIZES, [])), ['checks']);
});

test('a PR that reaches everything takes six runners, and no browser layer', () => {
  assert.deepEqual(names(prSlices(ALL, SIZES, ['@patch/wire', '@patch/auth'])), [
    'unit server 1/2',
    'unit server 2/2',
    'unit web',
    'unit host',
    'unit rest',
    'checks',
  ]);
});

test('a PR runs the browser specs it changes on one runner, and the whole layer when they are many', () => {
  const specs = Array.from({ length: 40 }, (_, i) => `s${i}.spec.ts`);
  const read = () => '';
  const diff = (files) => files.map((name) => `packages/web/e2e/${name}`);
  assert.deepEqual(
    changedSpecSlices(['packages/web/src/a.ts', ...diff(['gone.spec.ts'])], specs, read, new Map()),
    [],
  );
  const few = changedSpecSlices(diff(['s3.spec.ts', 's1.spec.ts']), specs, read, new Map());
  assert.deepEqual(names(few), ['browser changed']);
  assert.deepEqual([few[0].layers, few[0].specs], ['browser', 's1.spec.ts,s3.spec.ts']);
  assert.equal(few[0].system, true);
  assert.deepEqual(
    changedSpecSlices(diff(specs.slice(0, 11)), specs, read, new Map()),
    browserSlices(),
  );
});

test('a browser spec that opens a file by its path runs when that file changes', () => {
  const read = (path) =>
    path.endsWith('first-run.spec.ts') ? "join(HERE, '../../desktop/src/setup/setup.html')" : '';
  const slices = (...changed) =>
    changedSpecSlices(
      changed,
      ['a.spec.ts', 'b.spec.ts', 'c.spec.ts', 'first-run.spec.ts'],
      read,
      new Map(),
    );
  assert.deepEqual(
    slices('packages/desktop/src/setup/setup.html').map((s) => s.specs),
    ['first-run.spec.ts'],
  );
  assert.deepEqual(slices('packages/desktop/src/main.ts'), []);
});

test('a browser spec that imports what a changed file defines runs', () => {
  const { importers } = buildGraph(
    new Map([
      ['packages/wire/package.json', '{"name":"@patch/wire"}'],
      ['packages/wire/src/rows/index.ts', "export * from './turnLine';"],
      ['packages/wire/src/rows/turnLine.ts', 'export const userTurnLine = () => 1;'],
      ['packages/wire/src/rows/other.ts', 'export const other = 1;'],
      ['packages/web/e2e/a.spec.ts', "import { userTurnLine } from '@patch/wire/rows';"],
      ['packages/web/e2e/b.spec.ts', "import type { Line } from '@patch/wire/rows';"],
    ]),
  );
  const specs = ['a.spec.ts', 'b.spec.ts', 'c.spec.ts', 'd.spec.ts'];
  const slices = (file) => changedSpecSlices([file], specs, () => '', importers);
  assert.deepEqual(
    slices('packages/wire/src/rows/turnLine.ts').map((s) => [s.name, s.specs, s.once]),
    [['browser affected', 'a.spec.ts', true]],
  );
  assert.deepEqual(slices('packages/wire/src/rows/other.ts'), []);
  assert.deepEqual(
    slices('packages/web/e2e/a.spec.ts').map((s) => [s.name, s.specs, s.once]),
    [['browser changed', 'a.spec.ts', false]],
  );
});

test('a PR that reaches a few tests runs them on one runner, with the small packages', () => {
  const s = prSlices(
    { ...NONE, '@patch/web': ['src/a.test.ts'], '@patch/host': ['test/b.test.ts'] },
    SIZES,
    ['@patch/auth', '@patch/wire'],
  );
  assert.deepEqual(names(s), ['unit affected', 'checks']);
  assert.equal(s[0].packages, '@patch/auth,@patch/wire');
  assert.deepEqual(JSON.parse(s[0].tests), {
    '@patch/web': ['src/a.test.ts'],
    '@patch/host': ['test/b.test.ts'],
  });
  assert.equal(s[0].system, true);
});

test('only the suites that use Chromium or the keyring ask for them', () => {
  const [s] = prSlices({ ...NONE, '@patch/web': ['src/a.test.ts'] }, SIZES, []);
  assert.equal(s.system, false);
});

test('many affected files are spread over runners, each file once', () => {
  const affected = { ...NONE, '@patch/server': files(250), '@patch/web': files(200) };
  const s = prSlices(affected, SIZES, ['@patch/wire']).filter((x) => x.tests);
  assert.equal(s.length, 3);
  for (const suite of ['@patch/server', '@patch/web'])
    assert.deepEqual(
      s.flatMap((x) => JSON.parse(x.tests)[suite] ?? []),
      affected[suite],
    );
  assert.deepEqual(
    s.map((x) => x.packages),
    ['', '', '@patch/wire'],
  );
});

test('most of a suite is run as the whole suite, beside the files of the others', () => {
  const s = prSlices(
    { ...NONE, '@patch/web': files(400), '@patch/host': files(10), '@patch/mobile': 'all' },
    SIZES,
    ['@patch/wire'],
  );
  assert.deepEqual(names(s), ['unit web', 'unit rest', 'unit affected', 'checks']);
  assert.equal(s[1].packages, '@patch/mobile,@patch/wire');
  assert.equal(s[2].packages, '');
});

test('spread wide, a PR runs the same tests in more slices', () => {
  const rest = ['@patch/auth', '@patch/wire'];
  const all = prSlices(ALL, SIZES, rest, WIDE);
  assert.deepEqual(names(all), [
    'unit server 1/3',
    'unit server 2/3',
    'unit server 3/3',
    'unit web 1/2',
    'unit web 2/2',
    'unit host 1/2',
    'unit host 2/2',
    'unit mobile',
    'unit rest',
    'checks',
  ]);
  const packages = (slices) => [...new Set(slices.flatMap((x) => x.packages.split(',')))].sort();
  assert.deepEqual(packages(all), packages(prSlices(ALL, SIZES, rest)));
  assert.equal(all.find((x) => x.name === 'unit mobile').phone, true);

  const affected = { ...NONE, '@patch/server': files(250), '@patch/web': files(200) };
  const some = (spread) => prSlices(affected, SIZES, rest, spread).filter((x) => x.tests);
  assert.ok(some(WIDE).length > some().length);
  for (const suite of ['@patch/server', '@patch/web'])
    assert.deepEqual(
      some(WIDE).flatMap((x) => JSON.parse(x.tests)[suite] ?? []),
      affected[suite],
    );
  assert.equal(some(WIDE).filter((x) => x.packages === rest.join(',')).length, 1);
});

test('a PR spreads only while the lanes have room', () => {
  const lanes = (n) => Array(PR_LANES).fill(n);
  assert.equal(roomToSpread(10, lanes(0)), true);
  assert.equal(roomToSpread(PR_LANES, lanes(1)), true);
  assert.equal(roomToSpread(PR_LANES + 1, lanes(1)), false);
  assert.equal(roomToSpread(10, lanes(2)), false);
});

test('a PR joins the shortest lanes, and counts its own slices as it goes', () => {
  const slices = Array.from({ length: 4 }, (_, i) => ({ name: `s${i}` }));
  const lanes = inLanes(slices, 7, [2, 0, 3, 1]).map((s) => s.lane);
  assert.equal(lanes[0], 'pr-tests-1');
  assert.deepEqual(lanes.slice(1, 3).sort(), ['pr-tests-1', 'pr-tests-3']);
  assert.ok(!lanes.includes('pr-tests-2'));
});

test('two PR runs planned at once start in different lanes, and every lane is a real one', () => {
  const slices = Array.from({ length: 3 }, (_, i) => ({ name: `s${i}` }));
  const empty = Array(PR_LANES).fill(0);
  const lanes = (run) => inLanes(slices, run, empty).map((s) => s.lane);
  assert.equal(new Set([...lanes(41), ...lanes(42)]).size, 6);
  const used = new Set(Array.from({ length: PR_LANES }, (_, run) => lanes(run)[0]));
  assert.deepEqual(
    [...used].sort(),
    Array.from({ length: PR_LANES }, (_, i) => `pr-tests-${i}`).sort(),
  );
});

test('the suites on the longest runners take the first free ones', () => {
  const all = names(allSlices(['@patch/auth', '@patch/host', '@patch/server']));
  assert.match(all[0], /^unit server/);
  assert.equal(all.at(-1), 'checks');
});

test('a browser run and a PR that reaches everything are together the whole gate', () => {
  const packages = ['@patch/host', '@patch/web', '@patch/server', '@patch/mobile', '@patch/wire'];
  assert.deepEqual(
    names([...prSlices(ALL, SIZES, ['@patch/wire']), ...browserSlices()]).sort(),
    names(allSlices(packages)).sort(),
  );
});

test('only the runners that test the phone app, or check every package, install its dependencies', () => {
  const s = allSlices(['@patch/host', '@patch/web', '@patch/server', '@patch/mobile']);
  assert.deepEqual(
    s.filter((x) => x.phone).map((x) => x.name),
    ['unit rest', 'checks'],
  );
});

test("verify --quick runs the layers of CI's checks job", () => {
  const plan = (arg) =>
    execFileSync('node', ['scripts/verify.mjs', arg, '--plan'], { encoding: 'utf8' });
  assert.equal(plan('--quick'), plan(`--layers=${CHECKS.layers}`));
  assert.notEqual(plan('--quick'), plan('--layers=lint'));
});

test('a suite on one runner still names its shard, so its failed files can run alone', () => {
  const s = allSlices(['@patch/host', '@patch/mobile', '@patch/wire']);
  assert.deepEqual(
    s.filter((x) => x.layers === 'unit').map((x) => [x.name, x.packages, x.unitShard]),
    [
      ['unit host', '@patch/host', '1/1'],
      ['unit rest', '@patch/mobile,@patch/wire', ''],
    ],
  );
});

test('a split suite covers every shard once, and nothing else in the slice', () => {
  const server = allSlices(['@patch/server', '@patch/auth']).filter(
    (x) => x.packages === '@patch/server',
  );
  const n = server.length;
  assert.ok(n > 1);
  assert.deepEqual(
    server.map((x) => x.unitShard),
    Array.from({ length: n }, (_, i) => `${i + 1}/${n}`),
  );
});

test("main's slices together run every step of the gate", () => {
  const plan = (...args) =>
    execFileSync(
      'node',
      [fileURLToPath(new URL('./verify.mjs', import.meta.url)), '--plan', ...args],
      { encoding: 'utf8', env: { ...process.env, PATCH_RUN_BROWSER_GATE: '1' } },
    )
      .split('\n')
      .map((line) => line.split(': ')[0]);
  const layers = [...new Set(allSlices(['@patch/host']).flatMap((x) => x.layers.split(',')))];
  assert.deepEqual(plan(`--layers=${layers.join(',')}`), plan());
});
