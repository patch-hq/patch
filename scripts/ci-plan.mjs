#!/usr/bin/env node
// The slices of the test gate (scripts/verify.mjs) a run needs, one per runner,
// printed as JSON for the matrix in .github/workflows/test.yml.
//
//   node scripts/ci-plan.mjs --all               main: every layer, every package
//   node scripts/ci-plan.mjs --base origin/main  a PR: the cheap layers, the unit
//                                                suites this diff reaches, and the
//                                                browser layer if it can reach the SPA
//
// Each slice is {name, layers, packages, shard, unitShard, system}: the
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
// The browser slices come first: they are the longest, so they take the first
// free runners and the short unit slices fill in around them.

import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { BROWSER_GATE_PATHS } from './deploy-scope.mjs';

// The suites big enough to want runners of their own, and how many each is split over by vitest
// --shard, so that every slice's tests take about four minutes; the rest share one runner.
// `system`: the suite drives a real Chromium or the native keyring. Installing them takes a runner
// half a minute, so only the suites that use them do.
const OWN_RUNNERS = {
  '@patch/host': { shards: 3, system: true },
  '@patch/server': { shards: 3, system: true },
  '@patch/web': { shards: 2, system: false },
  '@patch/mobile': { shards: 1, system: false },
};

/** Root-level paths that cannot change a unit suite's result. */
const DOC_ONLY = [/^spec\//, /^docs\//, /^design\//, /^[^/]+\.md$/];

/** Does this diff reach outside the packages in a way turbo cannot attribute? */
export function forcesAll(changedFiles) {
  return changedFiles.some(
    (f) => !/^(packages|apps)\/[^/]+\//.test(f) && !DOC_ONLY.some((re) => re.test(f)),
  );
}

/** Can this diff change what the browser layer reports? */
export function reachesBrowser(changedFiles) {
  return (
    forcesAll(changedFiles) ||
    changedFiles.some((f) => BROWSER_GATE_PATHS.some((p) => f.startsWith(p)))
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

// The browser layer is about 28 minutes of tests plus 3 minutes of setup per runner. Eight
// shards end level with the longest unit slice, and with the eleven other slices and the Mac
// first run fill the 20 runners GitHub gives a free account.
export const BROWSER_SHARDS = 8;

/** The matrix: the browser shards if asked for, the cheap layers and the unit buckets. */
export function slices(packages, { browser }) {
  const out = [];
  if (browser) {
    for (let i = 1; i <= BROWSER_SHARDS; i++) {
      const shard = `${i}/${BROWSER_SHARDS}`;
      out.push({
        name: `browser ${shard}`,
        layers: 'browser',
        packages: '',
        shard,
        unitShard: '',
        system: true,
      });
    }
  }
  out.push(
    {
      name: 'checks',
      layers: 'lint,types,mock,personal,scripts',
      packages: '',
      shard: '',
      unitShard: '',
      system: false,
    },
  );
  for (const b of buckets(packages)) {
    for (let i = 1; i <= b.shards; i++) {
      out.push({
        name: b.shards === 1 ? `unit ${b.name}` : `unit ${b.name} ${i}/${b.shards}`,
        layers: 'unit',
        packages: b.packages,
        shard: '',
        unitShard: b.shards === 1 ? '' : `${i}/${b.shards}`,
        system: b.system,
      });
    }
  }
  return out;
}

function turboLs(extraArgs, env) {
  const out = execFileSync('pnpm', ['exec', 'turbo', 'ls', ...extraArgs, '--output=json'], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  // turbo may print notices before the JSON.
  const json = JSON.parse(out.slice(out.indexOf('{')));
  return json.packages.items.map((i) => i.name);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const argv = process.argv.slice(2);
  const all = argv.includes('--all');
  const baseIdx = argv.indexOf('--base');
  const base = baseIdx === -1 ? undefined : argv[baseIdx + 1];
  if (!all && !base) throw new Error('ci-plan: pass --all or --base <ref>');

  let packages;
  let why;
  let browser = true;
  if (all) {
    packages = turboLs([]);
    why = 'all packages (--all)';
  } else {
    const changed = execFileSync('git', ['diff', '--name-only', `${base}...HEAD`], {
      encoding: 'utf8',
    })
      .split('\n')
      .filter(Boolean);
    if (forcesAll(changed)) {
      packages = turboLs([]);
      why = `all packages: the diff changes files outside the packages (${changed
        .filter((f) => forcesAll([f]))
        .slice(0, 5)
        .join(', ')})`;
    } else {
      packages = turboLs(['--affected'], { TURBO_SCM_BASE: base });
      why = `affected by ${changed.length} changed file(s)`;
    }
    browser = reachesBrowser(changed);
  }
  console.error(`ci-plan: ${why}: ${packages.join(', ') || 'none'}; browser layer: ${browser}`);
  console.log(JSON.stringify(slices(packages, { browser })));
}
