import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { toCancel } from './restart-release.mjs';

const at = (minute) => new Date(Date.UTC(2026, 0, 1, 12, 0) + minute * 60_000).toISOString();
let id = 0;
const run = (sha, status, created, updated = created, conclusion = null, event = 'push') => ({
  id: ++id,
  head_sha: sha,
  status,
  conclusion,
  event,
  created_at: at(created),
  updated_at: at(updated),
});
const done = (sha, created, ended, conclusion = 'success') =>
  run(sha, 'completed', created, ended, conclusion);
const pick = (runs, sha, minute) =>
  toCancel([...runs].reverse(), sha, Date.parse(at(minute)))?.head_sha ?? null;

test('a release in its first minutes makes way for a newer commit', () => {
  const runs = [done('a', 0, 13), run('b', 'in_progress', 20), run('c', 'pending', 24)];
  assert.equal(pick(runs, 'c', 24.5), 'b');
});

test('a release GitHub calls queued, as some of its jobs are, is one that has started', () => {
  assert.equal(
    pick([done('a', 0, 13), run('b', 'queued', 20), run('c', 'pending', 24)], 'c', 24.5),
    'b',
  );
});

test('a release that is further on is left to finish', () => {
  assert.equal(
    pick([done('a', 0, 13), run('b', 'in_progress', 20), run('c', 'pending', 27)], 'c', 27.5),
    null,
  );
});

test('a release that waited its turn counts from when its turn came', () => {
  const runs = [done('a', 0, 13), run('b', 'in_progress', 2), run('c', 'pending', 18)];
  assert.equal(pick(runs, 'c', 18.5), 'b');
  assert.equal(
    pick([done('a', 0, 13), run('b', 'in_progress', 2), run('c', 'pending', 20)], 'c', 20.5),
    null,
  );
});

test('a row of restarts counts from its first release, so that one of them finishes', () => {
  const row = (last) => [
    done('a', 0, 13),
    done('b', 20, 23, 'cancelled'),
    run('c', 'in_progress', 23),
    run('d', 'pending', last),
  ];
  assert.equal(pick(row(25), 'd', 25.5), 'c');
  assert.equal(pick(row(27), 'd', 27.5), null);
});

test('a job that waited long for a runner of its own leaves the release alone', () => {
  assert.equal(
    pick([done('a', 0, 13), run('b', 'in_progress', 20), run('c', 'pending', 24)], 'c', 30),
    null,
  );
});

test('nothing is cancelled unless a newer commit is waiting', () => {
  assert.equal(pick([done('a', 0, 13), run('b', 'in_progress', 20)], 'b', 21), null);
  // Replaced by a newer push, whose own job decides.
  assert.equal(
    pick([done('a', 0, 13), run('b', 'in_progress', 20), done('c', 22, 23, 'cancelled')], 'c', 23),
    null,
  );
  assert.equal(pick([done('a', 0, 13), done('b', 20, 33), run('c', 'pending', 33)], 'c', 33), null);
});

test('a release started by hand is never cancelled', () => {
  const byHand = run('b', 'in_progress', 20, 20, null, 'workflow_dispatch');
  assert.equal(pick([done('a', 0, 13), byHand, run('c', 'pending', 24, 24)], 'c', 24.5), null);
});

test('the job that can cancel runs installs nothing', () => {
  const yml = readFileSync(
    new URL('../.github/workflows/restart-release.yml', import.meta.url),
    'utf8',
  );
  assert.deepEqual(
    yml.match(/uses: .*/g).map((u) => u.replace(/#.*/, '').trim()),
    ['uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262'],
  );
  assert.deepEqual(yml.match(/run: .*/g), ['run: node scripts/restart-release.mjs']);
  const script = readFileSync(new URL('./restart-release.mjs', import.meta.url), 'utf8');
  assert.deepEqual(
    script.match(/^import .*/gm).filter((l) => !l.includes("'node:")),
    [],
  );
});
