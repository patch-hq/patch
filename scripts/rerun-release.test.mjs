import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { leftAlone } from './rerun-release.mjs';

const step = (name, conclusion) => ({ name, conclusion });
const job = (name, conclusion, ...steps) => ({ name, conclusion, steps });
const failed = { id: 5, conclusion: 'failure', run_attempt: 1 };
const built = job('host', 'success', step('Set up job', 'success'), step('Build', 'success'));
// As GitHub reports one whose action would not download (run 53287049260).
const outage = job('stage', 'failure', step('Set up job', 'failure'));
const skipped = job('sign', 'skipped');

test('a run GitHub failed before any step of ours is run again', () => {
  assert.equal(leftAlone(failed, [built, outage, skipped], [failed, { id: 4 }]), null);
  // No machine took the job.
  assert.equal(leftAlone(failed, [built, job('mac', 'failure'), skipped], [failed]), null);
});

test('a failure in a step of ours is left for someone to read', () => {
  const ours = job('proof', 'failure', step('Set up job', 'success'), step('Prove', 'failure'));
  assert.match(leftAlone(failed, [ours, skipped], [failed]), /^proof failed in its own steps/);
  assert.match(leftAlone(failed, [ours, outage], [failed]), /^proof failed in its own steps/);
  const timedOut = job('proof', 'timed_out', step('Set up job', 'success'), step('Prove', 'x'));
  assert.match(leftAlone(failed, [timedOut, outage], [failed]), /^proof failed in its own steps/);
});

test('it is run again once only', () => {
  assert.equal(
    leftAlone({ ...failed, run_attempt: 2 }, [outage], [failed]),
    'not a first failure',
  );
  assert.equal(
    leftAlone({ ...failed, conclusion: 'cancelled' }, [outage], [failed]),
    'not a first failure',
  );
});

test('a newer run is never pushed out of the queue', () => {
  const newer = { id: 6, conclusion: null };
  assert.match(leftAlone(failed, [outage], [newer, failed]), /^run 6 is newer/);
  assert.equal(leftAlone(failed, [outage], [{ ...newer, conclusion: 'cancelled' }, failed]), null);
});

test('the job that can start runs uses no action and installs nothing', () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
  const yml = read('../.github/workflows/rerun-release.yml');
  assert.equal(yml.match(/uses:/), null);
  assert.deepEqual(yml.match(/run: .*/g), ['run: |', 'run: node scripts/rerun-release.mjs']);
  // What it fetches is all the script needs.
  assert.deepEqual(read('./rerun-release.mjs').match(/from '.*'/g), ["from './lib/is-main.mjs'"]);
  // It follows these two by name.
  assert.match(yml, /workflows: \[release, mac app\]/);
  assert.match(read('../.github/workflows/release.yml'), /^name: release$/m);
  assert.match(read('../.github/workflows/mac-app.yml'), /^name: mac app$/m);
});
