#!/usr/bin/env node
// The test files a slice's second attempt has to run: those that failed in the first.
//
//   node scripts/failed-test-files.mjs <vitest json report> <its log>   → a.test.ts,b.test.ts
//   node scripts/failed-test-files.mjs --browser <Playwright's log>     → a.spec.ts,b.spec.ts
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

if (isMain(import.meta.url)) {
  const [report, log] = process.argv.slice(2);
  if (report === '--browser') {
    console.log(failedSpecs(readFileSync(log, 'utf8')).join(','));
  } else if (existsSync(report)) {
    const files = failedFiles(JSON.parse(readFileSync(report, 'utf8')), readFileSync(log, 'utf8'));
    console.log(files.join(','));
  }
}
