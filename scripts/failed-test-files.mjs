#!/usr/bin/env node
// The test files a slice's second attempt has to run: those that failed in the first.
//
//   node scripts/failed-test-files.mjs <vitest json report> <its log>   → a.test.ts,b.test.ts
//
// Prints nothing when the report does not account for the whole failure: there is no
// report, no file in it failed, or vitest also met an error outside every test (a killed
// worker, a rejection nobody handled), which only its log shows. The whole slice then
// runs again.

import { existsSync, readFileSync } from 'node:fs';
import { isMain } from './lib/is-main.mjs';

export function failedFiles(report, log) {
  if (/Unhandled (Error|Rejection)/i.test(log)) return [];
  return report.testResults.filter((file) => file.status !== 'passed').map((file) => file.name);
}

if (isMain(import.meta.url)) {
  const [report, log] = process.argv.slice(2);
  if (existsSync(report)) {
    const files = failedFiles(JSON.parse(readFileSync(report, 'utf8')), readFileSync(log, 'utf8'));
    console.log(files.join(','));
  }
}
