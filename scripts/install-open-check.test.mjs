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
  mkdirSync(join(dir, 'web'), { recursive: true });
  for (const f of ['patch-server', 'install', 'server.env.example'])
    cpSync(join(TEMPLATE, f), join(dir, f));
  mkdirSync(join(dir, 'server/dist/scripts'), { recursive: true });
  writeFileSync(join(dir, 'server/dist/index.js'), '\n');
  // `patch-server key store`: this machine has a key store.
  writeFileSync(join(dir, 'server/dist/scripts/key.js'), "console.log('a key store');\n");
  writeFileSync(join(dir, 'web/index.html'), '<div id="root"></div>');
  writeFileSync(
    join(dir, 'open-check.mjs'),
    // Says what the server would read while it is being checked.
    `const fs = await import('node:fs');
const pending = process.argv[3] + '/open-check-pending';
console.log('open check for ${release}; pending: ' + fs.readFileSync(pending, 'utf8').trim());
process.exit(${checkExit});\n`,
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
  // Logs each call with the release `current` points at then; FAIL_ON names one to fail.
  w(
    'systemctl',
    `echo "$* @$(basename "$(readlink "${home}/current")")" >> "${join(root, 'systemctl.log')}"\ncase "$*" in "\${FAIL_ON:-none}") exit 1 ;; esac`,
  );
  w(
    'curl',
    `sha=$(sed -n 's/.*"gitSha":"\\([^"]*\\)".*/\\1/p' "${home}/current/build-info.json")\nprintf '{"gitSha":"%s"}' "$sha"`,
  );
  return bin;
}

function install(root, home, rel, env = {}) {
  return spawnSync('sh', [join(rel, 'install'), '--home', home], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${join(root, 'bin')}:${process.env.PATH}`,
      XDG_CONFIG_HOME: join(root, 'config'),
      ...env,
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

test('a unit that runs another home is left alone, and nothing is stopped or restarted', () => {
  const { root, home } = setup();
  const unitDir = join(root, 'config', 'systemd', 'user');
  mkdirSync(unitDir, { recursive: true });
  const unit = `[Service]\nEnvironment="PATCH_SERVER_HOME=${join(root, 'live')}"\n`;
  writeFileSync(join(unitDir, 'patch-server.service'), unit);
  const r = install(root, home, fakeRelease(root, '1.0.1', 0));
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /refusing to replace it/);
  assert.equal(readFileSync(join(unitDir, 'patch-server.service'), 'utf8'), unit);
  assert.equal(existsSync(join(root, 'systemctl.log')), false);
});

test('a passed check is no longer pending; a failed one stays pending for the release put back', () => {
  const { root, home } = setup();
  assert.equal(install(root, home, fakeRelease(root, '1.0.1', 0)).status, 0);
  assert.ok(!existsSync(join(home, 'open-check-pending')));
  assert.notEqual(install(root, home, fakeRelease(root, '1.0.2', 1)).status, 0);
  assert.equal(existsSync(join(home, 'open-check-pending')), process.platform !== 'darwin');
});

test('while the check runs, the pending mark names the release being checked', () => {
  const { root, home } = setup();
  const good = install(root, home, fakeRelease(root, '1.0.1', 0));
  assert.match(good.stdout, /pending: 1\.0\.1\b/);
  const bad = install(root, home, fakeRelease(root, '1.0.2', 1));
  assert.match(bad.stdout, /pending: 1\.0\.2\b/);
});

const systemctlCalls = (root) => readFileSync(join(root, 'systemctl.log'), 'utf8').split('\n');
const STOP_BOTH = '--user stop patch-server.socket patch-server';

// A Mac's installer only prepares a server: none of these paths run there.
const linuxOnly = { skip: process.platform === 'darwin' };

test(
  'a server from before releases were held is stopped, socket too, while current is still its own',
  linuxOnly,
  () => {
    const { root, home } = setup();
    install(root, home, fakeRelease(root, '1.0.1', 0));
    writeFileSync(join(root, 'systemctl.log'), '');
    assert.equal(install(root, home, fakeRelease(root, '1.0.2', 0)).status, 0);
    const calls = systemctlCalls(root);
    const stopped = calls.indexOf(`${STOP_BOTH} @1.0.1`);
    assert.ok(stopped >= 0, calls.join('\n'));
    assert.equal(calls[stopped + 1], '--user start patch-server.socket @1.0.2');
    assert.ok(calls.indexOf('--user restart patch-server @1.0.2') > stopped);
  },
);

test('a server that holds releases itself keeps its socket through an upgrade', linuxOnly, () => {
  const { root, home } = setup();
  const prev = fakeRelease(root, '1.0.1', 0);
  writeFileSync(join(prev, 'server/dist/self-update.js'), 'export function releaseOnTrial() {}\n');
  install(root, home, prev);
  writeFileSync(join(root, 'systemctl.log'), '');
  assert.equal(install(root, home, fakeRelease(root, '1.0.2', 0)).status, 0);
  assert.ok(!systemctlCalls(root).some((c) => c.startsWith(STOP_BOTH)));
});

test('an install that fails with the socket stopped starts it again', linuxOnly, () => {
  const { root, home } = setup();
  install(root, home, fakeRelease(root, '1.0.1', 0));
  for (const [version, fails] of [
    ['1.0.2', STOP_BOTH],
    ['1.0.3', '--user start patch-server.socket'],
    ['1.0.4', '--user restart patch-server'],
  ]) {
    writeFileSync(join(root, 'systemctl.log'), '');
    const r = install(root, home, fakeRelease(root, version, 0), { FAIL_ON: fails });
    assert.notEqual(r.status, 0, fails);
    const calls = systemctlCalls(root).filter(Boolean);
    assert.match(calls.at(-1), /^--user start patch-server\.socket patch-server @/, fails);
  }
});
