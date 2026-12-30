import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { APART_MINUTES, minutesUntil } from './start-full-tests.mjs';

const at = (minute) => new Date(Date.UTC(2026, 0, 1, 12, 0) + minute * 60_000).toISOString();
const run = (head_sha, created, conclusion = 'success', status = 'completed') => ({
  head_sha,
  created_at: at(created),
  conclusion,
  status,
});
const ask = (runs, minute = 60) => minutesUntil(runs, 'new', Date.parse(at(minute)));

test('they start on a new commit once the hour is about up, whichever way the last went', () => {
  assert.equal(ask([]), 0);
  assert.equal(ask([run('old', 0)]), 0);
  assert.equal(ask([run('old', 0, 'failure')]), 0);
});

test('too soon, a commit waits its turn and is not passed over', () => {
  assert.equal(ask([run('old', 20)]), 10);
  assert.equal(ask([run('old', 55, null, 'in_progress')]), 45);
});

test('they do not run twice on one commit, whichever way it went', () => {
  assert.equal(ask([run('new', 0)]), null);
  assert.equal(ask([run('new', 0, 'failure')]), null);
  assert.equal(ask([run('new', 59, null, 'queued')]), null);
});

test('they do not run beside themselves', () => {
  assert.ok(ask([run('old', 0, null, 'in_progress')]) > 0);
});

test('a run that was cancelled tested nothing', () => {
  assert.equal(ask([run('new', 55, 'cancelled')]), 0);
});

test('every merge asks, and the job outlasts the longest wait', () => {
  const yml = readFileSync(
    new URL('../.github/workflows/start-full-tests.yml', import.meta.url),
    'utf8',
  );
  assert.match(yml, /\n  push:\n    branches: \[main\]\n/);
  assert.match(yml, /\n  cancel-in-progress: false\n/);
  assert.ok(Number(/timeout-minutes: (\d+)\n    permissions/.exec(yml)[1]) > APART_MINUTES + 20);
});

test('the job that can start runs installs nothing', () => {
  const yml = readFileSync(
    new URL('../.github/workflows/start-full-tests.yml', import.meta.url),
    'utf8',
  );
  assert.equal(yml.match(/uses: /g).length, 1);
  assert.deepEqual(yml.match(/run: .*/g), ['run: node scripts/start-full-tests.mjs']);
  const script = readFileSync(new URL('./start-full-tests.mjs', import.meta.url), 'utf8');
  assert.deepEqual(script.match(/from '.*'/g), ["from './lib/is-main.mjs'"]);
});
