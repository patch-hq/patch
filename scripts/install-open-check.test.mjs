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
const trial = process.argv[3] + '/trial-release.json';
console.log('open check for ${release}; on trial: ' + fs.readFileSync(trial, 'utf8').trim());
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
  w('systemctl', `echo "$*" >> "${join(root, 'systemctl.log')}"`);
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

test('the release is on trial while it is checked, and no longer once kept or rolled back', () => {
  const { root, home } = setup();
  const onTrial = () => existsSync(join(home, 'trial-release.json'));
  const good = install(root, home, fakeRelease(root, '1.0.1', 0));
  assert.match(good.stdout, /on trial: \{"release":"1\.0\.1"\}/);
  assert.equal(onTrial(), false);
  const bad = install(root, home, fakeRelease(root, '1.0.2', 1));
  assert.match(bad.stdout, /on trial: \{"release":"1\.0\.2"\}/);
  assert.equal(onTrial(), false);
});
