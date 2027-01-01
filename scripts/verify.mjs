#!/usr/bin/env node
// THE gate (spec/19-testing.md § Verification) — every test layer that runs
// unattended, in one command. The release workflow runs this first and refuses to
// publish if it fails.
//
// Ordered cheapest-first so a typo fails in seconds rather than after the
// browser layer.
//
// The Surface layer is absent from THIS gate, but no longer from the deploy: it
// needs a device, and a device is slow (~4 minutes), not impossible. It runs as
// `pnpm smoke:android` — scripts/mobile-surface-smoke.mjs drives the shipped APK
// on a headless emulator through every tab and the whole new-chat flow.
//
// It used to say the surface layer "cannot run unattended", and nothing ran it.
// That is how the New chat tab shipped redirecting to itself: an infinite
// mount→replace loop that rendered a blank screen and wedged every other tab,
// past everything below. None of these layers can see it — the unit suite
// renders each screen against a STUBBED router, so a route table with two files
// on one URL, and a <Redirect> that resolves back to itself, are both invisible
// by construction. Only a real navigator on a real device has that opinion.
//
// Fails fast. A red step stops the run — there is no --continue, and no step is
// skippable by env var, because a gate with an override is not a gate.
//
// TEMPORARY EXCEPTION, 2026-09-17, widened 2026-09-18 (the user's explicit call,
// box-size workaround): on the dev box the browser layer is skipped
// UNCONDITIONALLY by default — set PATCH_RUN_BROWSER_GATE=1 to run it for one
// invocation. The release workflow sets it, so the layer gates every release.
// See that flag's own comment below. Remove both once the box is upgraded.

import { spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHECKS } from './ci-plan.mjs';
import { BROWSER_GATE_PATHS } from './deploy-scope.mjs';
import { browserShare, browserSpecs } from './lib/browser-share.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// `pnpm run test` covers three layers at once: the per-package unit suites, the
// wire contract suite, and the integration suites (the server's vitest include
// picks up test/e2e/*.e2e.test.ts, and web's integration render tests match its
// src include).
/** A port nothing is listening on, right now. */
async function freePort() {
  const srv = createServer();
  await new Promise((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', resolve);
  });
  const { port } = srv.address();
  await new Promise((resolve) => srv.close(resolve));
  return port;
}

// The browser layer gets a port of its OWN (see packages/web/playwright.config.ts).
// This box is shared with the agents' own chats, and on the default port
// Playwright would adopt whichever dev server happened to be up — someone else's
// tree, gone the moment they finished. That failed the gate as whole spec files
// dying with ERR_CONNECTION_REFUSED, which reads as a product regression and is
// not one.
const BROWSER_ENV = { ...process.env, PATCH_PW_PORT: String(await freePort()) };

// The release workflow splits the browser layer across parallel runners:
// PATCH_BROWSER_SHARD=2/4 runs the second quarter of the specs. Unset, the whole
// layer runs. A malformed value is an error, never "run everything": a typo that
// quietly ran (or skipped) the wrong slice would be a gate that lies.
const BROWSER_SHARD = process.env['PATCH_BROWSER_SHARD'];
if (BROWSER_SHARD !== undefined && !/^[1-9]\d*\/[1-9]\d*$/.test(BROWSER_SHARD)) {
  console.error(`verify: PATCH_BROWSER_SHARD must look like 2/4, got "${BROWSER_SHARD}"`);
  process.exit(1);
}
// PATCH_BROWSER_SPECS=a.spec.ts,b.spec.ts runs those alone: the ones a PR changes. A few are
// run three times over, as a test that passes only sometimes would stop the releases after it.
// PATCH_BROWSER_ONCE=true runs them once: specs the PR does not change, but may break.
const ALL_SPECS = browserSpecs(resolve(REPO_ROOT, 'packages/web/e2e'));
const CHANGED_SPECS = process.env['PATCH_BROWSER_SPECS']?.split(',');
for (const spec of CHANGED_SPECS ?? []) {
  if (!ALL_SPECS.includes(spec)) {
    console.error(`verify: PATCH_BROWSER_SPECS names "${spec}", which is not a browser spec`);
    process.exit(1);
  }
}
const BROWSER_SHARE =
  BROWSER_SHARD === undefined
    ? (CHANGED_SPECS ?? [])
    : browserShare(ALL_SPECS, ...BROWSER_SHARD.split('/').map(Number));
// --browser-files=a.spec.ts runs only those of the shard, and the load targets if they are its
// own: a slice's second attempt, as --unit-files below.
const RERUN_SPECS = listArg('browser-files');
if (
  RERUN_SPECS !== null &&
  (BROWSER_SHARD === undefined ||
    RERUN_SPECS.length === 0 ||
    !RERUN_SPECS.every((spec) => BROWSER_SHARE.includes(spec)))
) {
  console.error('verify: --browser-files needs PATCH_BROWSER_SHARD and specs of that shard');
  process.exit(1);
}
const BROWSER_FILES = [
  ...(RERUN_SPECS ?? BROWSER_SHARE).map((spec) => `/e2e/${spec}$`),
  ...(CHANGED_SPECS && CHANGED_SPECS.length <= 10 && process.env['PATCH_BROWSER_ONCE'] !== 'true'
    ? ['--repeat-each=3']
    : []),
];

// CI splits the gate across runners (.github/workflows/test.yml): each runner
// runs a slice with --layers, and the slices together are the whole gate.
// --packages narrows the unit layer to those workspace packages (a PR runs only
// the packages its diff can reach; main runs them all). Both are absent on a
// hand run, which means everything. An unknown layer is an error, never "run
// everything", for the same reason as a malformed shard.
const LAYER_IDS = ['lint', 'types', 'unit', 'browser', 'mock', 'personal', 'host-asks', 'scripts'];
function listArg(name) {
  const a = process.argv.slice(2).find((x) => x.startsWith(`--${name}=`));
  return a
    ? a
        .slice(name.length + 3)
        .split(',')
        .filter(Boolean)
    : null;
}
// --quick is the layers of CI's "checks" job (`pnpm verify:quick`), run before a push.
const LAYERS = process.argv.includes('--quick') ? CHECKS.layers.split(',') : listArg('layers');
for (const l of LAYERS ?? []) {
  if (!LAYER_IDS.includes(l)) {
    console.error(`verify: unknown layer "${l}" (layers: ${LAYER_IDS.join(', ')})`);
    process.exit(1);
  }
}
const PACKAGES = listArg('packages');
if (
  PACKAGES !== null &&
  (PACKAGES.length === 0 || !PACKAGES.every((p) => /^@patch\/[a-z0-9-]+$/.test(p)))
) {
  console.error(`verify: --packages must list @patch/* packages, got "${PACKAGES.join(',')}"`);
  process.exit(1);
}

// --unit-shard=2/3 runs a third of one package's suite (vitest --shard), so a
// suite too slow for one runner can be spread over several. Only with a single
// vitest package in --packages: other runners have no --shard.
const UNIT_SHARD = process.argv
  .slice(2)
  .find((a) => a.startsWith('--unit-shard='))
  ?.slice('--unit-shard='.length);
if (UNIT_SHARD !== undefined) {
  if (!/^[1-9]\d*\/[1-9]\d*$/.test(UNIT_SHARD)) {
    console.error(`verify: --unit-shard must look like 2/3, got "${UNIT_SHARD}"`);
    process.exit(1);
  }
  if (PACKAGES === null || PACKAGES.length !== 1) {
    console.error('verify: --unit-shard needs exactly one package in --packages');
    process.exit(1);
  }
}

// --unit-files=a.test.ts,b.test.ts runs only those files of the package: a slice's second
// attempt, over the files that failed in its first (scripts/failed-test-files.mjs).
const UNIT_FILES = listArg('unit-files');
if (UNIT_FILES !== null && (UNIT_FILES.length === 0 || UNIT_SHARD === undefined)) {
  console.error('verify: --unit-files needs --unit-shard and at least one file');
  process.exit(1);
}
// PATCH_UNIT_TESTS={"@patch/web":["src/a.test.ts"]} runs those files of each package named, after
// any in --packages: a PR's slice, over the tests its diff can affect (scripts/ci-plan.mjs).
const UNIT_TESTS = Object.entries(JSON.parse(process.env['PATCH_UNIT_TESTS'] || '{}'));
for (const [name, files] of UNIT_TESTS) {
  if (!/^@patch\/[a-z0-9-]+$/.test(name) || files.length === 0 || files.some((f) => f[0] === '-')) {
    console.error(`verify: PATCH_UNIT_TESTS must list test files by package, got "${name}"`);
    process.exit(1);
  }
}
// With PATCH_UNIT_REPORT the slice also writes vitest's own report there, which names them.
const UNIT_REPORT = process.env['PATCH_UNIT_REPORT'];
const UNIT_ARGS = [
  ...(UNIT_FILES ?? (UNIT_SHARD === undefined ? [] : [`--shard=${UNIT_SHARD}`])),
  ...(UNIT_SHARD !== undefined && UNIT_REPORT
    ? ['--reporter=default', '--reporter=json', `--outputFile.json=${UNIT_REPORT}`]
    : []),
];

/** `pnpm run test` for some packages. A CI runner has nothing else to do and takes four at once. */
function turboTest(packages, args) {
  return [
    ...['pnpm', 'exec', 'turbo', 'run', 'test'],
    `--concurrency=${process.env['CI'] ? 4 : 1}`,
    '--env-mode=loose',
    ...packages.map((p) => `--filter=${p}`),
    ...(args.length === 0 ? [] : ['--', ...args]),
  ];
}

const ALL_STEPS = [
  { id: 'lint', label: 'lint', argv: ['pnpm', 'run', 'lint'] },
  { id: 'types', label: 'types', argv: ['pnpm', 'run', 'typecheck'] },
  ...(PACKAGES === null && UNIT_TESTS.length > 0
    ? []
    : [
        {
          id: 'unit',
          label: 'unit + contract + integration',
          argv: PACKAGES === null ? ['pnpm', 'run', 'test'] : turboTest(PACKAGES, UNIT_ARGS),
        },
      ]),
  ...UNIT_TESTS.map(([name, files]) => ({
    id: 'unit',
    label: `${files.length} test files of ${name}`,
    argv: turboTest([name], files),
  })),
  {
    id: 'browser',
    label: 'browser',
    argv: [
      'pnpm',
      '--filter',
      '@patch/web',
      'exec',
      'playwright',
      'test',
      '--project=chromium',
      ...BROWSER_FILES,
    ],
    env: BROWSER_ENV,
    // The one step that is skippable, and only on the narrowest of grounds: it
    // exercises the SPA in a real browser, so a commit that cannot reach the SPA
    // cannot change its result. Everything else stays unconditional — lint,
    // types and the unit/contract/integration layer are cheap relative to what
    // they catch, and cross-package breakage is exactly what they exist for.
    skippableWhenUntouched: BROWSER_GATE_PATHS,
  },
  // The load targets (spec/19 § Load targets) time the real app against a real
  // server, so they run alone, after the rest of the browser layer: a
  // one-second target measured while other workers hold the CPU measures the
  // CPU. Once per gate — on the first shard — not split across shards.
  ...(!CHANGED_SPECS && (BROWSER_SHARD === undefined || BROWSER_SHARD.startsWith('1/'))
    ? [
        {
          id: 'browser',
          label: 'load targets',
          argv: [
            'pnpm',
            '--filter',
            '@patch/web',
            'exec',
            'playwright',
            'test',
            '--project=load-targets',
          ],
          env: BROWSER_ENV,
          skippableWhenUntouched: BROWSER_GATE_PATHS,
        },
      ]
    : []),
  { id: 'mock', label: 'mock leakage', argv: ['node', 'scripts/mock-check.mjs', '--quiet'] },
  // Patch is a public product: no one person's hosts or ids in what a stranger runs.
  { id: 'personal', label: 'personal strings', argv: ['node', 'scripts/personal-check.mjs'] },
  // One owner of "the server asks a host and waits": no new hand-written pending map.
  { id: 'host-asks', label: 'host asks', argv: ['node', 'scripts/host-asks-check.mjs'] },
  // Guards what this very gate — and the deploy around it — decides to run and
  // ship. 5ms, and a wrong answer here is a deploy that reports success without
  // shipping the change. Deliberately NOT skippable.
  // Guards the deploy's own judgement: what it decides to ship, whether the
  // published OTA is the commit it claims, and whether the surface smoke can
  // tell a blank screen from a working one. ~40ms, deliberately NOT skippable —
  // every failure they cover is a deploy that reports success and is not one.
  { id: 'scripts', label: 'deploy + release checks', argv: ['pnpm', 'run', 'test:scripts'] },
];

/**
 * Paths this run may skip the browser layer for, passed as
 * `--changed=a,b,c`.
 *
 * Absent — a hand-run `node scripts/verify.mjs`, or a caller that could not
 * attribute its diff — means run EVERYTHING. The flag can only ever narrow the
 * gate when someone has positively established what changed; not knowing is
 * never grounds for skipping.
 */
const changedArg = process.argv.slice(2).find((a) => a.startsWith('--changed='));
const changed = changedArg
  ? changedArg.slice('--changed='.length).split(',').filter(Boolean)
  : null;

// TEMPORARY, widened 2026-09-18 (the user's call): the box is too small to run the
// full Playwright suite at all right now — every attempt tonight either ran
// 45-800s under real load and then failed on tests unrelated to whatever was
// actually being shipped, or was killed outright by the OOM killer mid-run.
// It was costing real time and shipping nothing extra for it, so this is now
// an unconditional skip rather than a per-invocation opt-in — still loud
// (the warning below prints on every run) so it can't ship silently. Remove
// this block once the box is upgraded; `PATCH_RUN_BROWSER_GATE=1` re-enables
// it for a single invocation in the meantime (e.g. to check a real browser
// regression once the box is quiet).
const SKIP_BROWSER_GATE_TEMP = process.env['PATCH_RUN_BROWSER_GATE'] !== '1';
if (SKIP_BROWSER_GATE_TEMP) {
  console.warn(
    '\n!!! verify: skipping the browser/e2e layer UNCONDITIONALLY (box-size workaround, ' +
      'maintainer approved 2026-09-17, widened 2026-09-18 — the box cannot reliably run this suite ' +
      'at all right now). Whatever is broken in the browser layer ships without being caught. ' +
      'Set PATCH_RUN_BROWSER_GATE=1 to run it anyway for one invocation. Remove this flag and ' +
      'this block once the box is upgraded. !!!\n',
  );
}

const STEPS = ALL_STEPS.filter((step) => {
  if (LAYERS !== null && !LAYERS.includes(step.id)) return false;
  if (SKIP_BROWSER_GATE_TEMP && (step.label === 'browser' || step.label === 'load targets'))
    return false;
  if (!changed || !step.skippableWhenUntouched) return true;
  const touched = changed.some((f) => step.skippableWhenUntouched.some((p) => f.startsWith(p)));
  if (!touched) {
    console.log(
      `\n=== verify: skipping ${step.label} — nothing under ` +
        `${step.skippableWhenUntouched.join(', ')} changed in these ${changed.length} file(s) ===`,
    );
  }
  return touched;
});

// Silence must be distinguishable from success (CLAUDE.md). Two layers of this
// gate spend real Claude tokens and are therefore opt-in — say so out loud, or a
// green run reads as though they passed. They stopped every deploy dead once the
// account hit its monthly spend limit, which is why they are off by default.
if (process.env['PATCH_REAL_CLAUDE'] !== '1') {
  console.log(
    '\nnote: the real-Claude layers (real-backend, mcp-tools-real-sdk) are SKIPPED — ' +
      'they spend tokens.\n      Run them deliberately: ' +
      'PATCH_REAL_CLAUDE=1 pnpm --filter @patch/host exec vitest run test/real-backend.integration.test.ts\n' +
      '      The run has its own home, so off a Mac pass the login as CLAUDE_CODE_OAUTH_TOKEN.',
  );
}

// `--plan`: name the layers this invocation would run, and run none of them.
if (process.argv.includes('--plan')) {
  for (const step of STEPS) console.log(`${step.label}: ${step.argv.join(' ')}`);
  process.exit(0);
}

for (const [i, step] of STEPS.entries()) {
  const n = `${i + 1}/${STEPS.length}`;
  console.log(`\n=== verify ${n}: ${step.label} ===`);
  const started = Date.now();
  const [cmd, ...args] = step.argv;
  const r = spawnSync(cmd, args, {
    cwd: REPO_ROOT,
    stdio: 'inherit',
    ...(step.env ? { env: step.env } : {}),
  });
  const secs = ((Date.now() - started) / 1000).toFixed(0);
  if (r.error) {
    console.error(`\nverify FAILED at ${step.label}: ${r.error.message}`);
    process.exit(1);
  }
  if (r.status !== 0) {
    console.error(`\nverify FAILED at ${step.label} (exit ${r.status}) after ${secs}s`);
    process.exit(r.status ?? 1);
  }
  console.log(`--- ${step.label} ok (${secs}s) ---`);
}

console.log('\nverify: all layers green');
