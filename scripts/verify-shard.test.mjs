// The release workflow splits the browser layer with PATCH_BROWSER_SHARD=i/n.
// A malformed value must stop the gate before any layer runs: a typo that
// quietly ran the whole layer (or the wrong slice) would be a gate that lies.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const verify = join(dirname(fileURLToPath(import.meta.url)), 'verify.mjs');

for (const bad of ['2', '0/4', '2/0', 'a/b', '2/4/6', '']) {
  test(`PATCH_BROWSER_SHARD=${JSON.stringify(bad)} is refused before anything runs`, () => {
    const r = spawnSync('node', [verify], {
      env: { ...process.env, PATCH_BROWSER_SHARD: bad },
      encoding: 'utf8',
    });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /PATCH_BROWSER_SHARD must look like 2\/4/);
    assert.doesNotMatch(r.stdout, /=== verify/);
  });
}

// The load targets run once per gate, alone, on the first shard; the rest of
// the browser layer is split across every shard.
function plan(shard) {
  const r = spawnSync('node', [verify, '--plan'], {
    env: { ...process.env, PATCH_BROWSER_SHARD: shard, PATCH_RUN_BROWSER_GATE: '1' },
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.split('\n').filter((l) => /^[a-z +]+: /.test(l));
}

test('shard 1/4 runs its slice of the browser specs, then the load targets alone', () => {
  const lines = plan('1/4');
  const browser = lines.findIndex((l) => l.startsWith('browser: '));
  const targets = lines.findIndex((l) => l.startsWith('load targets: '));
  assert.match(lines[browser], /--project=chromium \/e2e\/\S+\.spec\.ts\$/);
  assert.doesNotMatch(lines[browser], /--shard/);
  assert.match(lines[targets], /--project=load-targets$/);
  assert.ok(targets > browser);
});

test('the other shards run their slice and no load targets', () => {
  for (const shard of ['2/4', '3/4', '4/4']) {
    const lines = plan(shard);
    assert.ok(lines.some((l) => /--project=chromium \/e2e\/\S+\.spec\.ts\$/.test(l)));
    assert.ok(!lines.some((l) => l.startsWith('load targets: ')));
  }
});

test("--browser-files runs those of the shard alone, once, and still the shard's load targets", () => {
  const run = (shard, files) =>
    spawnSync('node', [verify, '--layers=browser', '--plan', `--browser-files=${files}`], {
      env: { ...process.env, PATCH_BROWSER_SHARD: shard, PATCH_RUN_BROWSER_GATE: '1' },
      encoding: 'utf8',
    });
  const share = (shard) => [
    ...plan(shard)
      .join()
      .matchAll(/\/e2e\/(\S+\.spec\.ts)\$/g),
  ];
  const [[, first]] = share('1/4');
  const [[, second]] = share('2/4');
  const good = run('1/4', first);
  assert.equal(good.status, 0, good.stderr);
  assert.ok(good.stdout.includes(`--project=chromium /e2e/${first}$\n`), good.stdout);
  assert.match(good.stdout, /load targets: /);
  assert.doesNotMatch(run('2/4', second).stdout, /load targets: /);
  for (const files of [second, '']) assert.equal(run('1/4', files).status, 1);
});

test('PATCH_BROWSER_SPECS runs those specs three times over, and no load targets', () => {
  const run = (specs, once = 'false') =>
    spawnSync('node', [verify, '--layers=browser', '--plan'], {
      env: {
        ...process.env,
        PATCH_BROWSER_SPECS: specs,
        PATCH_BROWSER_ONCE: once,
        PATCH_RUN_BROWSER_GATE: '1',
      },
      encoding: 'utf8',
    });
  const good = run('bad-link.spec.ts');
  assert.equal(good.status, 0, good.stderr);
  assert.match(good.stdout, /--project=chromium \/e2e\/bad-link\.spec\.ts\$ --repeat-each=3\n/);
  assert.doesNotMatch(good.stdout, /load targets/);
  assert.doesNotMatch(run('bad-link.spec.ts', 'true').stdout, /repeat-each/);
  const bad = run('bad-link.spec.ts,nowhere.spec.ts');
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /names "nowhere\.spec\.ts", which is not a browser spec/);
});
