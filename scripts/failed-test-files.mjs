#!/usr/bin/env node
// The test files a slice's second attempt has to run: those that failed in the first.
//
//   node scripts/failed-test-files.mjs <vitest json report> <its log>   → a.test.ts,b.test.ts
//   node scripts/failed-test-files.mjs --browser <Playwright's log>     → a.spec.ts,b.spec.ts
//   node scripts/failed-test-files.mjs --packages <turbo's log>         → @patch/mobile {"@patch/mobile":["a.test.ts"]}
//
// Prints nothing when that does not account for the whole failure: there is no
// report, no file in it failed, or vitest also met an error outside every test (a killed
// worker, a rejection nobody handled), which only its log shows. The whole slice then
// runs again.

import { existsSync, readFileSync } from 'node:fs';
import { isMain } from './lib/is-main.mjs';

export function failedFiles(report, log) {
  if (/Unhandled (Error|Rejection)/i.test(log)) return [];
  return report.testResults.filter((file) => file.status !== 'passed').map((file) => file.name);
}

/**
 * Playwright's list ends with every failure, numbered, and how many there were. The two have to
 * agree: a load target that failed, a test that never ran or an error outside every test is not
 * in the specs named here.
 */
export function failedSpecs(log) {
  const text = log.replace(/\x1b\[[0-9;]*m/g, '');
  if (/^ +\d+ (did not run|interrupted)$|not a part of any test/m.test(text)) return [];
  const failures = [...text.matchAll(/^ +(\d+)\) \[chromium\] › e2e\/(\S+?):\d+:\d+ › /gm)];
  const counts = [...text.matchAll(/^ +(\d+) failed$/gm)];
  if (counts.length !== 1 || new Set(failures.map((m) => m[1])).size !== Number(counts[0][1]))
    return [];
  return [...new Set(failures.map((m) => m[2]))];
}

/**
 * Of several packages turbo tested in one run, the one that failed and its files. Only when a
 * single package failed, and vitest names as many files as it counts. The others need nothing
 * here: turbo keeps the result of each that passed, and runs the ones it stopped.
 */
export function failedPackage(log) {
  const text = log.replace(/\x1b\[[0-9;]*m/g, '');
  if (/Unhandled (Error|Rejection)/i.test(text)) return null;
  const packages = new Set([...text.matchAll(/(@patch\/[\w-]+)#test: command /g)].map((m) => m[1]));
  const counts = [...text.matchAll(/^ *Test Files +(\d+) failed/gm)];
  const files = new Set(
    [...text.matchAll(/^ *FAIL +(\S+\.test\.[cm]?[jt]sx?) /gm)].map((m) => m[1]),
  );
  if (packages.size !== 1 || counts.length !== 1 || files.size !== Number(counts[0][1]))
    return null;
  return { name: [...packages][0], files: [...files] };
}

if (isMain(import.meta.url)) {
  const [report, log] = process.argv.slice(2);
  if (report === '--browser') {
    console.log(failedSpecs(readFileSync(log, 'utf8')).join(','));
  } else if (report === '--packages') {
    const failed = failedPackage(readFileSync(log, 'utf8'));
    if (failed) console.log(`${failed.name} ${JSON.stringify({ [failed.name]: failed.files })}`);
  } else if (existsSync(report)) {
    const files = failedFiles(JSON.parse(readFileSync(report, 'utf8')), readFileSync(log, 'utf8'));
    console.log(files.join(','));
  }
}
