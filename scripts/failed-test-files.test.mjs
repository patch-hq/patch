import { test } from 'node:test';
import assert from 'node:assert/strict';
import { failedFiles } from './failed-test-files.mjs';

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
