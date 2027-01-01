#!/usr/bin/env node
// The slices of the test gate (scripts/verify.mjs) a run needs, one per runner,
// printed as JSON for the matrix in .github/workflows/test.yml.
//
//   node scripts/ci-plan.mjs --all               main: every layer, every package,
//                                                the browser layer in shards
//   node scripts/ci-plan.mjs --browser           the browser layer alone: what a PR's
//                                                own run leaves out
//   node scripts/ci-plan.mjs --base origin/main  a PR: the cheap layers, and the
//                                                unit tests this diff can affect, and
//                                                the browser specs it changes, or that open or
//                                                import a file it changes
//
// Each slice is {name, layers, packages, tests, shard, specs, once, unitShard, system, phone}: the verify.mjs
// --layers, --packages and --unit-shard it runs, the test files it runs of other packages
// (PATCH_UNIT_TESTS), its PATCH_BROWSER_SHARD or PATCH_BROWSER_SPECS (PATCH_BROWSER_ONCE), and whether the runner
// needs Chromium, Xvfb and the keyring, and the phone app's dependencies. On a branch they also have the `lane` they wait in.
//
// A PR runs the tests its diff can affect: of the big suites, the files affected-tests.mjs
// finds; of the small packages, the whole of each one the diff touches or that depends on it
// (turbo's --affected). A change to what every test runs on, such as the lockfile, the root
// tsconfig or this gate, runs everything. Main always runs everything, before it publishes.
//
// Runners are what a busy day runs out of (the account has 20 at once), and each one spends
// a minute setting up. So a suite fills one runner with workers before it is given a second,
// and a PR spreads the same tests over more runners only while the lanes have room (WIDE).
//
// The big suites come first, then the browser slices: a run is as long as its last
// slice to finish, so the longest take the first free runners and the short ones fill
// in around them.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path/posix';
import { affectedTests, reachesAll, repoGraph, suiteSizes } from './affected-tests.mjs';
import { browserSpecs } from './lib/browser-share.mjs';
import { isMain } from './lib/is-main.mjs';

// The suites big enough to want runners of their own, and how many each is split over by vitest
// --shard, so that every slice's tests take six to eight minutes; the rest share one runner.
// How many files a runner tests at once is in each package's vitest config.
// `system`: the suite drives a real Chromium or the native keyring. Installing them takes a runner
// half a minute, so only the suites that use them do.
const OWN_RUNNERS = {
  '@patch/server': { shards: 2, system: true },
  '@patch/web': { shards: 1, system: false },
  '@patch/host': { shards: 1, system: true },
};

/** How a run's unit tests are shared out: the runners of the big suites, and how long a runner's share is. */
const PACKED = { runners: OWN_RUNNERS, seconds: 420 };
/** The same tests in shares of about four minutes, for a PR that finds room (roomToSpread). */
export const WIDE = {
  runners: {
    '@patch/server': { shards: 3, system: true },
    '@patch/web': { shards: 2, system: false },
    '@patch/host': { shards: 2, system: true },
    '@patch/mobile': { shards: 1, system: false, phone: true },
  },
  seconds: 270,
};

/** Split the packages to test into runner-sized groups: {name, packages, shards, system}. */
export function buckets(packages, runners = OWN_RUNNERS) {
  const own = Object.keys(runners).filter((p) => packages.includes(p));
  const rest = packages.filter((p) => !(p in runners)).sort();
  return [
    ...own.map((p) => ({ name: p.replace('@patch/', ''), packages: p, ...runners[p] })),
    ...(rest.length ? [{ name: 'rest', packages: rest.join(','), shards: 1, system: false }] : []),
  ];
}

// Four shards end level with the longest unit slice.
export const BROWSER_SHARDS = 4;

/** One slice; what it does not set is empty. */
const slice = (fields) => ({
  packages: '',
  tests: '',
  shard: '',
  specs: '',
  once: false,
  unitShard: '',
  system: false,
  phone: true,
  ...fields,
});

/** Every shard of a job split `n` ways: `1/n` to `n/n`. */
const shardsOf = (n) => Array.from({ length: n }, (_, i) => `${i + 1}/${n}`);

export function browserSlices() {
  return shardsOf(BROWSER_SHARDS).map((shard) =>
    slice({ name: `browser ${shard}`, layers: 'browser', shard, system: true, phone: false }),
  );
}

const E2E = 'packages/web/e2e/';

/**
 * The browser specs a PR adds or changes, those that open a file it changes by its path (the
 * desktop app's first page, the website), and those that import what a file it changes defines,
 * which run before it merges; the rest of the layer waits for the hourly run. Only a spec's own
 * imports count: followed any further, every other PR would run dozens. More than a runner's share of them is run as the whole layer.
 *
 * @param {string[]} changed every path in the diff
 * @param {string[]} specs every browser spec there is (browser-share.mjs)
 * @param {(path: string) => string} read a spec's text
 * @param {Map<string, Set<string>>} importers each file to those that import from it (buildGraph)
 */
export function changedSpecSlices(changed, specs, read, importers) {
  const opens = (path) =>
    [...read(path).matchAll(/['"`]((?:\.\.\/)+[^'"`\n]+)['"`]/g)].some(([, to]) =>
      changed.includes(join(dirname(path), to)),
    );
  const imports = (path) => changed.some((file) => importers.get(file)?.has(path));
  const own = specs.filter((spec) => changed.includes(E2E + spec) || opens(E2E + spec));
  const affected = specs.filter((spec) => !own.includes(spec) && imports(E2E + spec));
  if (own.length + affected.length > specs.length / BROWSER_SHARDS) return browserSlices();
  const some = (name, list, once) =>
    list.length === 0
      ? []
      : [slice({ name, layers: 'browser', specs: list.join(), once, system: true, phone: false })];
  // A spec the PR leaves alone has been passing: one run shows whether the change breaks it.
  return [...some('browser changed', own, false), ...some('browser affected', affected, true)];
}

export function unitSlices(packages, { runners } = PACKED) {
  return buckets(packages, runners).flatMap((b) => {
    const unit = { layers: 'unit', packages: b.packages, system: b.system };
    if (b.name === 'rest') return [slice({ ...unit, name: 'unit rest' })];
    // Only the phone app's own suite runs anything of its, which is a quarter of what is installed.
    // A suite on one runner is shard 1/1: a slice that names its shard can run its failed
    // files alone the second time.
    return shardsOf(b.shards).map((unitShard) =>
      slice({
        ...unit,
        phone: b.phone ?? false,
        name: b.shards === 1 ? `unit ${b.name}` : `unit ${b.name} ${unitShard}`,
        unitShard,
      }),
    );
  });
}

export const CHECKS = slice({
  name: 'checks',
  layers: 'lint,types,mock,personal,host-asks,scripts',
});

// How long all of a suite takes on one runner, to share out the files of several.
const SUITE_SECONDS = {
  '@patch/server': 814,
  '@patch/web': 452,
  '@patch/host': 349,
  '@patch/mobile': 300,
  '@patch/client': 120,
};
const REST_SECONDS = 120;

/**
 * What a PR waits for: the unit tests its diff reaches and the cheap layers.
 *
 * @param {Record<string, 'all' | string[]>} affected the big suites (affected-tests.mjs)
 * @param {Record<string, number>} sizes how many test files each of them has
 * @param {string[]} rest the small packages to test
 * @param spread PACKED or WIDE
 */
export function prSlices(affected, sizes, rest, spread = PACKED) {
  const whole = [];
  const files = [];
  for (const [suite, seconds] of Object.entries(SUITE_SECONDS)) {
    const tests = affected[suite];
    // Most of a suite is run as the suite, in its usual slices.
    if (tests === 'all' || tests.length > 0.8 * sizes[suite]) whole.push(suite);
    else for (const file of tests) files.push({ suite, file, seconds: seconds / sizes[suite] });
  }
  if (files.length === 0) return [...unitSlices([...whole, ...rest], spread), CHECKS];

  // The small packages ride with a suite that is on the shared runner, or else with the files.
  const shared = whole.some((suite) => !(suite in spread.runners));
  const extra = shared || rest.length === 0 ? 0 : REST_SECONDS;
  const total = files.reduce((sum, f) => sum + f.seconds, extra);
  const n = Math.ceil(total / spread.seconds);
  const mixed = Array.from({ length: n }, (_, i) => ({
    packages: i === n - 1 && extra > 0 ? rest.join(',') : '',
    tests: {},
  }));
  let at = 0;
  for (const { suite, file, seconds } of files) {
    const { tests } = mixed[Math.min(n - 1, Math.floor((at * n) / total))];
    (tests[suite] ??= []).push(file);
    at += seconds;
  }
  return [
    ...unitSlices(shared ? [...whole, ...rest] : whole, spread),
    ...mixed.map(({ packages, tests }, i) =>
      slice({
        name: n === 1 ? 'unit affected' : `unit affected ${i + 1}/${n}`,
        layers: 'unit',
        packages,
        tests: JSON.stringify(tests),
        system: Object.keys(tests).some((suite) => OWN_RUNNERS[suite]?.system),
      }),
    ),
    CHECKS,
  ];
}

// How many of the account's 20 runners pull requests, and browser runs started by hand on a
// branch, may test on at once. GitHub hands out runners in no order of importance, so without a
// limit a busy hour holds up every release; this leaves a release four, and the first to come free.
export const PR_LANES = 16;

/**
 * Give each slice of a branch's run a lane. One job runs in a lane at a time and the others wait their
 * turn (test.yml § verify). A job cannot change lanes once it is in one, so each slice joins
 * the shortest. Among equals each run starts at a different one: two runs planned at the same
 * moment see the same lanes.
 *
 * @param {number[]} queued how many jobs each lane holds, running and waiting
 */
export function inLanes(slices, runNumber, queued) {
  const length = [...queued];
  const order = length.map((_, i) => (runNumber * 5 + i) % length.length);
  return slices.map((s) => {
    const lane = order.reduce((best, l) => (length[l] < length[best] ? l : best));
    length[lane] += 1;
    return { ...s, lane: laneName(lane) };
  });
}

/**
 * Whether a PR may spread its tests over the `count` runners WIDE wants: the lanes then hold no more
 * than two jobs each on average. Past that, every extra minute of setting up is one another PR waits.
 */
export const roomToSpread = (count, queued) =>
  queued.reduce((a, b) => a + b, count) <= 2 * queued.length;

/** The concurrency group a lane is (test.yml § verify). */
const laneName = (lane) => `pr-tests-${lane}`;

/** How many jobs a lane holds. GitHub answers 404 for one that is empty. */
async function jobsInLane(lane) {
  const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_TOKEN } = process.env;
  const res = await fetch(
    `${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/actions/concurrency_groups/${laneName(lane)}`,
    {
      headers: { authorization: `Bearer ${GITHUB_TOKEN}`, accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(20_000),
    },
  );
  if (res.status === 404) return 0;
  if (!res.ok) throw new Error(`ci-plan: lane ${lane}: ${res.status} ${await res.text()}`);
  return (await res.json()).total_count;
}

/** The release gate: every layer of every package. */
export const allSlices = (packages) => [...unitSlices(packages), ...browserSlices(), CHECKS];

function turboLs(extraArgs, env) {
  const out = execFileSync('pnpm', ['exec', 'turbo', 'ls', ...extraArgs, '--output=json'], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  // turbo may print notices before the JSON.
  const json = JSON.parse(out.slice(out.indexOf('{')));
  return json.packages.items.map((i) => i.name);
}

/** Why the diff from `base` runs what it does, and its slices: packed, and spread wide. */
function planFor(base) {
  const changed = execFileSync('git', ['diff', '--name-only', `${base}...HEAD`], {
    encoding: 'utf8',
  })
    .split('\n')
    .filter(Boolean);
  const graph = repoGraph();
  const affected = affectedTests(graph, changed);
  // Turbo sees no change outside the packages, and the release scripts have tests in them.
  const outside = changed.some(
    (f) => reachesAll(f) || /^(scripts|\.github|release|testing)\//.test(f),
  );
  const rest = (outside ? turboLs([]) : turboLs(['--affected'], { TURBO_SCM_BASE: base })).filter(
    (p) => !(p in SUITE_SECONDS),
  );
  const sizes = suiteSizes(graph);
  const counts = Object.entries(affected).map(
    ([suite, tests]) =>
      `${suite} ${tests === 'all' ? sizes[suite] : tests.length} of ${sizes[suite]}`,
  );
  const cause = changed.find(reachesAll);
  const read = (path) => readFileSync(path, 'utf8');
  return [
    `${cause ? `everything, for ${cause}` : `${changed.length} changed file(s)`}: ${counts.join(', ')}; whole: ${rest.join(', ') || 'none'}`,
    ...[PACKED, WIDE].map((spread) => [
      ...changedSpecSlices(changed, browserSpecs(E2E), read, graph.importers),
      ...prSlices(affected, sizes, rest, spread),
    ]),
  ];
}

async function printInLanes(why, packed, wide = packed) {
  const run = Number(process.env['GITHUB_RUN_NUMBER'] || NaN);
  if (!Number.isInteger(run)) throw new Error('ci-plan: lanes need GITHUB_RUN_NUMBER');
  const queued = await Promise.all(Array.from({ length: PR_LANES }, (_, i) => jobsInLane(i)));
  const slices = roomToSpread(wide.length, queued) ? wide : packed;
  print(
    `${why}; ${slices.length} jobs (${packed.length} packed, ${wide.length} wide); jobs in each lane: ${queued.join(' ')}`,
    inLanes(slices, run, queued),
  );
}

function print(why, slices) {
  console.error(`ci-plan: ${why}`);
  console.log(JSON.stringify(slices));
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const mode = argv[0];
  if (mode === '--all') {
    print('everything', allSlices(turboLs([])));
  } else if (mode === '--browser') {
    await printInLanes('the browser layer', browserSlices());
  } else if (mode === '--base' && argv[1]) {
    await printInLanes(...planFor(argv[1]));
  } else {
    throw new Error('ci-plan: pass --all, --browser or --base <ref>');
  }
}
