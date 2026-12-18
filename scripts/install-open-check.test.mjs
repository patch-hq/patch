// The installer's open check and rollback, run for real with a stub systemctl
// and curl (a laptop must not restart a real unit). The stub curl answers
// /api/healthz with whatever release `current` points at, as a restart would.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const TEMPLATE = join(here, '..', 'packages/server/release');

function fakeRelease(root, release, checkExit) {
  const dir = join(root, 'rel', `patch-server-${release}`);
  mkdirSync(join(dir, 'server/dist'), { recursive: true });
  mkdirSync(join(dir, 'web'), { recursive: true });
  for (const f of ['patch-server', 'install', 'server.env.example'])
    cpSync(join(TEMPLATE, f), join(dir, f));
  writeFileSync(join(dir, 'server/dist/index.js'), '\n');
  writeFileSync(join(dir, 'web/index.html'), '<div id="root"></div>');
  writeFileSync(
    join(dir, 'open-check.mjs'),
    `console.log('open check for ${release}'); process.exit(${checkExit});\n`,
  );
  const sha = `sha${release.replace(/\./g, '')}`;
  writeFileSync(
    join(dir, 'build-info.json'),
    JSON.stringify({ release, version: release, gitSha: sha }),
  );
  return dir;
}

function stubs(root, home) {
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  const w = (name, body) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  w('systemctl', 'exit 0');
  w(
    'curl',
    `sha=$(sed -n 's/.*"gitSha":"\\([^"]*\\)".*/\\1/p' "${home}/current/build-info.json")\nprintf '{"gitSha":"%s"}' "$sha"`,
  );
  return bin;
}

function install(root, home, rel) {
  return spawnSync('sh', [join(rel, 'install'), '--home', home], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${join(root, 'bin')}:${process.env.PATH}`,
      XDG_CONFIG_HOME: join(root, 'config'),
    },
  });
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'patch-open-check-'));
  const home = join(root, 'home');
  stubs(root, home);
  return { root, home };
}

test('an app that does not open is rolled back, recorded, and the install fails loudly', () => {
  const { root, home } = setup();
  assert.equal(install(root, home, fakeRelease(root, '1.0.1', 0)).status, 0);
  const bad = install(root, home, fakeRelease(root, '1.0.2', 1));
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /does not open — rolling back/);
  assert.match(bad.stderr, /release 1\.0\.2 REJECTED.*1\.0\.1 is running again/);
  assert.match(readlinkSync(join(home, 'current')), /versions\/1\.0\.1$/);
  const marker = JSON.parse(readFileSync(join(home, 'rejected-release.json'), 'utf8'));
  assert.equal(marker.release, '1.0.2');
  assert.equal(marker.rolledBackTo, '1.0.1');
});

test('a release that opens installs, and clears an older rejection', () => {
  const { root, home } = setup();
  install(root, home, fakeRelease(root, '1.0.1', 0));
  install(root, home, fakeRelease(root, '1.0.2', 1));
  assert.ok(existsSync(join(home, 'rejected-release.json')));
  const ok = install(root, home, fakeRelease(root, '1.0.3', 0));
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(readlinkSync(join(home, 'current')), /versions\/1\.0\.3$/);
  assert.equal(existsSync(join(home, 'rejected-release.json')), false);
});

test('a check that cannot run is said loudly and does not roll back', () => {
  const { root, home } = setup();
  install(root, home, fakeRelease(root, '1.0.1', 0));
  const r = install(root, home, fakeRelease(root, '1.0.2', 3));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /open check could not run/);
  assert.match(readlinkSync(join(home, 'current')), /versions\/1\.0\.2$/);
});

test('a first install that does not open has nothing to roll back to and fails', () => {
  const { root, home } = setup();
  const r = install(root, home, fakeRelease(root, '1.0.1', 1));
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /no previous release to put back/);
});

// A server that is moving its records onto the database answers /api/healthz with `migrating` and progress.
// The stub curl does that for its first `migratingCalls` answers (progress advancing, or standing still), then
// answers as a restart would.
function migratingStubs(root, home, { migratingCalls, advancing }) {
  const bin = join(root, 'bin');
  const count = join(root, 'curl-count');
  const w = (name, body) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  writeFileSync(count, '0');
  w(
    'curl',
    `n=$(cat "${count}"); n=$((n + 1)); echo $n > "${count}"
if [ "$n" -le ${migratingCalls} ]; then
  d=${advancing ? '$n' : '1'}
  printf '{"gitSha":"x","migrating":{"phase":"importing","chatsDone":%s,"chatsTotal":10,"tick":%s}}' "$d" "$d"
  exit 0
fi
sha=$(sed -n 's/.*"gitSha":"\\([^"]*\\)".*/\\1/p' "${home}/current/build-info.json")
printf '{"gitSha":"%s"}' "$sha"`,
  );
  w('systemctl', `echo "$* at $(cat "${count}")" >> "${join(root, 'systemctl.log')}"; exit 0`);
}

function installWith(root, home, rel, extraEnv) {
  return spawnSync('sh', [join(rel, 'install'), '--home', home], {
    encoding: 'utf8',
    env: {
      ...process.env,
      ...extraEnv,
      PATH: `${join(root, 'bin')}:${process.env.PATH}`,
      XDG_CONFIG_HOME: join(root, 'config'),
    },
  });
}

test('a server that is migrating is waited for while its progress advances, then checked', () => {
  const { root, home } = setup();
  migratingStubs(root, home, { migratingCalls: 5, advancing: true });
  const r = installWith(root, home, fakeRelease(root, '1.0.1', 0), {
    PATCH_MIGRATION_STALL_SECONDS: '3',
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /server is migrating records \(importing\)/);
  assert.match(r.stdout, /is up on .* serving sha101/);
  assert.match(r.stdout, /open check for 1\.0\.1/);
});

test('a migration whose progress stands still fails the install after the bound', () => {
  const { root, home } = setup();
  migratingStubs(root, home, { migratingCalls: 1000, advancing: false });
  const r = installWith(root, home, fakeRelease(root, '1.0.1', 0), {
    PATCH_MIGRATION_STALL_SECONDS: '2',
  });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /migrating records but made no progress for 2s/);
  assert.doesNotMatch(r.stdout, /open check for/);
});

test('an install does not restart a server that is migrating until it has finished', () => {
  const { root, home } = setup();
  migratingStubs(root, home, { migratingCalls: 4, advancing: true });
  const r = installWith(root, home, fakeRelease(root, '1.0.1', 0), {
    PATCH_MIGRATION_STALL_SECONDS: '5',
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /running server is migrating records; waiting for it before restarting/);
  const restart = readFileSync(join(root, 'systemctl.log'), 'utf8')
    .split('\n')
    .find((l) => l.startsWith('--user restart patch-server at'));
  assert.ok(restart, 'the unit was restarted');
  // Restarted only once the stub had stopped reporting a migration (its fifth answer or later).
  assert.ok(Number(restart.split(' at ')[1]) >= 4, restart);
});
