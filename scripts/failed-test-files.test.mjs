import { test } from 'node:test';
import assert from 'node:assert/strict';
import { failedFiles, failedPackage, failedSpecs } from './failed-test-files.mjs';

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

// As turbo prints the packages of a slice, each one's output whole.
const turbo = (
  fails,
  count,
  error = '##[error]@patch/mobile#test: command (/r) pnpm run test exited (1)',
) =>
  [
    ' Test Files  188 passed (188)',
    ...fails.map((file) => ` FAIL  ${file} > bubbles > renders`),
    `\x1b[2m Test Files \x1b[22m ${count} failed | 393 passed | 1 skipped (395)`,
    error,
  ].join('\n');

test('names the package that failed among several, and its files', () => {
  const log = turbo(['__tests__/a.test.tsx', '__tests__/a.test.tsx', '__tests__/b.test.ts'], 2);
  assert.deepEqual(failedPackage(log), {
    name: '@patch/mobile',
    files: ['__tests__/a.test.tsx', '__tests__/b.test.ts'],
  });
});

test('names no package when that is not the whole of what went wrong', () => {
  const one = ['__tests__/a.test.tsx'];
  for (const log of [
    '',
    turbo(one, 2),
    turbo(one, 1, ''),
    `${turbo(one, 1)}\n@patch/wire#test: command (/r) pnpm run test exited (1)`,
    `${turbo(one, 1)}\n Test Files  1 failed (3)`,
    `${turbo(one, 1)}\nUnhandled Rejection`,
    '@patch/desktop#test: command (/r) pnpm run test exited (1)',
  ])
    assert.equal(failedPackage(log), null, log);
});
