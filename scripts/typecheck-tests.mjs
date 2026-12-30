#!/usr/bin/env node
// Typechecks every package's test directory (packages/*/tsconfig.test.json).
// `turbo typecheck` only covers src/, so a renamed or moved method called from a
// test used to go unnoticed until that test ran.
//
// The tests already carry old errors, so this is a ratchet: scripts/typecheck-tests.baseline.json
// records them (path + code + normalised message, no line numbers, with a count), and the
// check fails on any error beyond it. Fixing errors is welcome; run with
// --update to shrink the baseline. --update refuses to add errors to a package that already has a baseline.
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const baselinePath = join(root, 'scripts', 'typecheck-tests.baseline.json');
const update = process.argv.includes('--update');
const only = process.argv.find((a) => a.startsWith('--package='))?.slice('--package='.length);

const packages = readdirSync(join(root, 'packages'))
  .filter((p) => existsSync(join(root, 'packages', p, 'tsconfig.test.json')))
  .filter((p) => !only || p === only)
  .sort();

// TS messages quote type dumps ("{ a: string; ... 46 more ...; }") that change whenever a widely
// used type gains a field. Quoted text is kept only when it is a plain identifier or path
// (property names, type names, module specifiers); anything else collapses to '_'.
function normalise(message) {
  return message
    .replace(/\s*Did you mean[^?]*\?/, '')
    .replace(/(?<!\w)'([^']*)'(?!\w)/g, (q, inner) => (/^[\w$.@/-]+$/.test(inner) ? q : "'_'"))
    .replace(/\b\d+ more\b/g, 'N more');
}

// TS2552/TS2551 are TS2304/TS2339 with a spelling suggestion attached; the suggestion comes and goes.
const normaliseCode = (c) => ({ TS2552: 'TS2304', TS2551: 'TS2339' })[c] ?? c;

async function errorsFor(pkg) {
  const cwd = join(root, 'packages', pkg);
  // tsc exits non-zero when it finds errors, which execFile rejects with.
  const r = await run('pnpm', ['exec', 'tsc', '-p', 'tsconfig.test.json', '--pretty', 'false'], {
    cwd,
    maxBuffer: 256 * 1024 * 1024,
  }).catch((failure) => failure);
  const out = `${r.stdout}${r.stderr}`;
  const counts = {};
  let sawError = false;
  for (const line of out.split('\n')) {
    const m = /^(.+?)\(\d+,\d+\): error (TS\d+): (.*)$/.exec(line);
    if (!m) continue;
    sawError = true;
    // Line numbers are left out so unrelated edits to a test file don't churn the baseline.
    const key = `${m[1]} ${normaliseCode(m[2])} ${normalise(m[3])}`.replaceAll(root, '');
    counts[key] = (counts[key] ?? 0) + 1;
  }
  if (r instanceof Error && !sawError) {
    console.error(
      `typecheck-tests: tsc failed in ${pkg} with no diagnostics: ${r.message}\n${out}`,
    );
    process.exit(2);
  }
  return counts;
}

// Baseline keys are normalised on load so an older, full-message baseline still matches.
function loadBaseline() {
  if (!existsSync(baselinePath)) return {};
  const raw = JSON.parse(readFileSync(baselinePath, 'utf8'));
  const out = {};
  for (const [pkg, errs] of Object.entries(raw)) {
    out[pkg] = {};
    for (const [k, n] of Object.entries(errs)) {
      const m = /^(\S+) (TS\d+) (.*)$/s.exec(k);
      const nk = m ? `${m[1]} ${normaliseCode(m[2])} ${normalise(m[3])}` : k;
      out[pkg][nk] = (out[pkg][nk] ?? 0) + n;
    }
  }
  return out;
}

const baseline = loadBaseline();
const next = { ...baseline };
let failed = false;

const errors = await Promise.all(packages.map(errorsFor));
for (const [i, pkg] of packages.entries()) {
  const now = errors[i];
  const was = baseline[pkg] ?? {};
  const added = [];
  let fixed = 0;
  for (const [k, n] of Object.entries(now)) {
    const extra = n - (was[k] ?? 0);
    if (extra > 0) added.push(`${k}${extra > 1 ? `  (x${extra})` : ''}`);
  }
  for (const [k, n] of Object.entries(was)) fixed += Math.max(0, n - (now[k] ?? 0));
  const total = Object.values(now).reduce((a, b) => a + b, 0);
  console.log(`typecheck-tests: ${pkg}: ${total} error(s), ${added.length} new, ${fixed} fixed`);
  // --update may seed a package that has no baseline yet; it never grows an existing one.
  if (added.length && !(update && !(pkg in baseline))) {
    failed = true;
    for (const a of added) console.error(`  NEW ${a}`);
  }
  if (!added.length || (update && !(pkg in baseline)))
    next[pkg] = Object.fromEntries(Object.entries(now).sort());
}

if (update) {
  if (failed) {
    console.error('typecheck-tests: not updating the baseline while there are new errors.');
    process.exit(1);
  }
  for (const k of Object.keys(next)) if (!Object.keys(next[k]).length) delete next[k];
  writeFileSync(baselinePath, `${JSON.stringify(next, null, 2)}\n`);
  console.log('typecheck-tests: baseline updated.');
} else if (failed) {
  console.error(
    '\ntypecheck-tests: test code no longer typechecks. Fix the call, do not add to the baseline.',
  );
  process.exit(1);
}
