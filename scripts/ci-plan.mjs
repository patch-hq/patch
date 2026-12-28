#!/usr/bin/env node
// The slices of the test gate (scripts/verify.mjs) a run needs, one per runner,
// printed as JSON for the matrix in .github/workflows/test.yml.
//
//   node scripts/ci-plan.mjs --all               main: every layer, every package,
//                                                the browser layer in shards
//   node scripts/ci-plan.mjs --browser           the browser layer alone: what a PR's
//                                                own run leaves out
//   node scripts/ci-plan.mjs --base origin/main  a PR: the cheap layers, and the
//                                                unit suites this diff reaches
//
// A PR's slices also have a `lane`. Each slice is {name, layers, packages, shard, unitShard, system}: the
// verify.mjs --layers, --packages and --unit-shard it runs, its PATCH_BROWSER_SHARD, and whether the
// runner needs Chromium, Xvfb and the keyring. Together a run's slices cover
// every layer it is meant to run; no runner repeats another's work.
//
// A PR runs the packages its diff touches and everything that depends on them
// (turbo's --affected). Turbo does not count a change outside the workspace
// packages: a lockfile bump, the root tsconfig or a vitest config "affects"
// nothing by its reckoning. So any change outside packages/ and apps/ that is
// not plain documentation runs every package. Main always runs everything.
//
// Runners are what a busy day runs out of (the account has 20 at once), and each one spends
// a minute setting up. So a suite fills one runner with workers before it is given a second.
//
// The big suites come first, then the browser slices: a run is as long as its last
// slice to finish, so the longest take the first free runners and the short ones fill
// in around them.

import { execFileSync } from 'node:child_process';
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

/** Root-level paths that cannot change a unit suite's result. */
const DOC_ONLY = [/^spec\//, /^docs\//, /^design\//, /^[^/]+\.md$/];

/** Does this diff reach outside the packages in a way turbo cannot attribute? */
export function forcesAll(changedFiles) {
  return changedFiles.some(
    (f) => !/^(packages|apps)\/[^/]+\//.test(f) && !DOC_ONLY.some((re) => re.test(f)),
  );
}

/** Split the packages to test into runner-sized groups: {name, packages, shards, system}. */
export function buckets(packages) {
  const own = Object.keys(OWN_RUNNERS).filter((p) => packages.includes(p));
  const rest = packages.filter((p) => !(p in OWN_RUNNERS)).sort();
  return [
    ...own.map((p) => ({ name: p.replace('@patch/', ''), packages: p, ...OWN_RUNNERS[p] })),
    ...(rest.length ? [{ name: 'rest', packages: rest.join(','), shards: 1, system: false }] : []),
  ];
}

// Four shards end level with the longest unit slice.
export const BROWSER_SHARDS = 4;

/** One slice; what it does not set is empty. */
const slice = (fields) => ({ packages: '', shard: '', unitShard: '', system: false, ...fields });

/** Every shard of a job split `n` ways: `1/n` to `n/n`. */
const shardsOf = (n) => Array.from({ length: n }, (_, i) => `${i + 1}/${n}`);

export function browserSlices() {
  return shardsOf(BROWSER_SHARDS).map((shard) =>
    slice({ name: `browser ${shard}`, layers: 'browser', shard, system: true }),
  );
}

export function unitSlices(packages) {
  return buckets(packages).flatMap((b) => {
    const unit = { layers: 'unit', packages: b.packages, system: b.system };
    if (b.name === 'rest') return [slice({ ...unit, name: 'unit rest' })];
    // A suite on one runner is shard 1/1: a slice that names its shard can run its failed
    // files alone the second time.
    return shardsOf(b.shards).map((unitShard) =>
      slice({
        ...unit,
        name: b.shards === 1 ? `unit ${b.name}` : `unit ${b.name} ${unitShard}`,
        unitShard,
      }),
    );
  });
}

export const CHECKS = slice({ name: 'checks', layers: 'lint,types,mock,personal,scripts' });

/** What a PR waits for: the unit suites its diff reaches and the cheap layers. */
export const prSlices = (packages) => [...unitSlices(packages), CHECKS];

// How many of the account's 20 runners pull requests may test on at once. GitHub hands out
// runners in no order of importance, so without a limit a busy hour of pull requests holds up
// every release; this leaves a release eight.
export const PR_LANES = 12;

/**
 * Give each slice of a PR a lane. One job runs in a lane at a time and the others wait their
 * turn (test.yml § verify). Runs take the lanes in rotation, so two in a row share none.
 */
export const inLanes = (slices, runNumber) =>
  slices.map((s, i) => ({ ...s, lane: ((runNumber % PR_LANES) * 6 + i) % PR_LANES }));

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

/** The packages the diff from `base` can reach, and why. */
function affectedBy(base) {
  const changed = execFileSync('git', ['diff', '--name-only', `${base}...HEAD`], {
    encoding: 'utf8',
  })
    .split('\n')
    .filter(Boolean);
  const outside = changed.filter((f) => forcesAll([f]));
  return outside.length > 0
    ? [`all packages: the diff changes ${outside.slice(0, 5).join(', ')}`, turboLs([])]
    : [
        `affected by ${changed.length} changed file(s)`,
        turboLs(['--affected'], { TURBO_SCM_BASE: base }),
      ];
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
    print('the browser layer', browserSlices());
  } else if (mode === '--base' && argv[1]) {
    const [why, packages] = affectedBy(argv[1]);
    const run = Number(process.env['GITHUB_RUN_NUMBER'] || NaN);
    if (!Number.isInteger(run)) throw new Error('ci-plan: --base needs GITHUB_RUN_NUMBER');
    print(`${why}: ${packages.join(', ') || 'none'}`, inLanes(prSlices(packages), run));
  } else {
    throw new Error('ci-plan: pass --all, --browser or --base <ref>');
  }
}
