import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { whyNot } from './start-full-tests.mjs';

const at = (minute) => new Date(Date.UTC(2026, 0, 1, 12, 0) + minute * 60_000).toISOString();
const run = (head_sha, created, conclusion = 'success', status = 'completed') => ({
  head_sha,
  created_at: at(created),
  conclusion,
  status,
});
const ask = (runs, minute = 60) => whyNot(runs, 'new', Date.parse(at(minute)));

test('they start on a new commit once the hour is about up', () => {
  assert.equal(ask([]), null);
  assert.equal(ask([run('old', 0)]), null);
  assert.equal(ask([run('old', 0, 'failure')]), null);
  assert.match(ask([run('old', 20)]), /40 minutes ago/);
});

test('they do not run twice on one commit, whichever way it went', () => {
  assert.match(ask([run('new', 0)]), /have run on new/);
  assert.match(ask([run('new', 0, 'failure')]), /have run on new/);
});

test('they do not run beside themselves', () => {
  assert.match(ask([run('old', 0, null, 'in_progress')]), /are running/);
  assert.match(ask([run('old', 0, null, 'queued')]), /are running/);
});

test('a run that was cancelled tested nothing', () => {
  assert.equal(ask([run('new', 55, 'cancelled')]), null);
});

test('they do not wait for GitHub to keep a schedule', () => {
  const yml = readFileSync(
    new URL('../.github/workflows/start-full-tests.yml', import.meta.url),
    'utf8',
  );
  assert.match(yml, /\n  push:\n    branches: \[main\]\n/);
  const [, names] = /\n  workflow_run:\n    workflows: \[(.*)\]\n/.exec(yml);
  // A workflow_run names a workflow by its title, and one that no longer exists is never missed.
  const titles = ['release', 'mac-app'].map(
    (file) =>
      /^name: (.*)$/m.exec(
        readFileSync(new URL(`../.github/workflows/${file}.yml`, import.meta.url), 'utf8'),
      )[1],
  );
  assert.deepEqual(names.split(', '), titles);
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
