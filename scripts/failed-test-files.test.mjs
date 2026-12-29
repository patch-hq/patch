import { test } from 'node:test';
import assert from 'node:assert/strict';
import { failedFiles, failedSpecs } from './failed-test-files.mjs';

const report = {
  testResults: [
    { name: '/r/a.test.ts', status: 'passed' },
    { name: '/r/b.test.ts', status: 'failed' },
  ],
};

test('names the files that failed', () => {
  assert.deepEqual(failedFiles(report, 'FAIL b.test.ts'), ['/r/b.test.ts']);
});

test('names none when a file is not what failed, so the whole slice runs again', () => {
  assert.deepEqual(failedFiles({ testResults: [report.testResults[0]] }, ''), []);
  assert.deepEqual(failedFiles(report, 'Vitest caught 1 unhandled error\nUnhandled Rejection'), []);
});

// As Playwright's list reporter ends a run.
const failure = (n, at) =>
  `  ${n}) [chromium] › e2e/${at} › dock › the wheel scrolls \n\n    Error: x\n`;
const ended = (failures, summary) =>
  `  ✘  49 [chromium] › e2e/a.spec.ts\n${failures}\n${summary}\n`;

test('names the browser specs that failed, each once', () => {
  const log = ended(
    failure(1, 'a.spec.ts:204:5') + failure(2, 'a.spec.ts:9:1') + failure(3, 'deep/b.spec.ts:1:1'),
    '  \x1b[31m3 failed\x1b[39m\n    [chromium] › e2e/a.spec.ts:204:5 › dock\n  340 passed (8.5m)',
  );
  assert.deepEqual(failedSpecs(log), ['a.spec.ts', 'deep/b.spec.ts']);
});

test('names no spec when they are not the whole of what went wrong', () => {
  const one = failure(1, 'a.spec.ts:204:5');
  for (const log of [
    '',
    ended('', '  343 passed (8.5m)'),
    ended(one, '  2 failed\n  341 passed (8.5m)'),
    ended(one, '  1 failed\n  4 did not run\n  338 passed (8.5m)'),
    ended(one, '  1 failed\n  1 interrupted\n  338 passed (8.5m)'),
    ended(one, '  1 failed\n  1 error was not a part of any test, see above for details'),
    ended(one.replace('[chromium]', '[load-targets]'), '  1 failed\n  4 passed (1.0m)'),
  ])
    assert.deepEqual(failedSpecs(log), [], log);
});
