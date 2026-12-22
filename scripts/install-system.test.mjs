// The --system installer under a real root: what root runs on an upgrade must
// not be a file the service's user could have written. It makes a user and
// writes systemd units, so it runs only on a throwaway CI box (the
// `root-install` job); systemctl and curl are stubs.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readlinkSync } from 'node:fs';
import { rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const skip = process.env.PATCH_ROOT_INSTALL_TEST !== '1' && 'needs a throwaway Linux box and root';
const TEMPLATE = join(dirname(fileURLToPath(import.meta.url)), '..', 'packages/server/release');
const USER = 'patchtest';
let root;
let uid;

const sh = (command) => spawnSync('sh', ['-c', command], { encoding: 'utf8' });
const asUser = (command) =>
  spawnSync('su', ['-s', '/bin/sh', USER, '-c', command], { encoding: 'utf8' });

function script(path, body) {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

function fakeRelease(release, checkExit) {
  const dir = join(root, 'rel', `patch-server-${release}`);
  mkdirSync(join(dir, 'web'), { recursive: true });
  for (const f of ['patch-server', 'install', 'server.env.example'])
    cpSync(join(TEMPLATE, f), join(dir, f));
  mkdirSync(join(dir, 'server/dist/scripts'), { recursive: true });
  writeFileSync(join(dir, 'server/dist/index.js'), '\n');
  writeFileSync(join(dir, 'server/dist/scripts/key.js'), "console.log('a key store');\n");
  writeFileSync(join(dir, 'web/index.html'), '<div id="root"></div>');
  writeFileSync(join(dir, 'open-check.mjs'), `process.exit(${checkExit});\n`);
  const info = { release, version: release, gitSha: `sha${release.replace(/\./g, '')}` };
  writeFileSync(join(dir, 'build-info.json'), JSON.stringify(info));
  return dir;
}

function install(home, rel) {
  script(
    join(root, 'bin/curl'),
    `sha=$(sed -n 's/.*"gitSha":"\\([^"]*\\)".*/\\1/p' "${home}/current/build-info.json")\nprintf '{"gitSha":"%s"}' "$sha"`,
  );
  // One unit per box: the last case's names its own home.
  rmSync('/etc/systemd/system/patch-server.service', { force: true });
  return spawnSync('sh', [join(rel, 'install'), '--system', '--user', USER, '--home', home], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}` },
  });
}

/** A home as the installer used to leave it: every file in it the service user's. */
function oldHome(name) {
  const home = join(root, name);
  const prev = join(home, 'versions', '0.9.0');
  mkdirSync(dirname(prev), { recursive: true });
  cpSync(fakeRelease('0.9.0', 0), prev, { recursive: true });
  for (const d of ['data', 'logs', 'node/bin']) mkdirSync(join(home, d), { recursive: true });
  script(join(home, 'node/bin/node'), `touch "${join(root, `${name}-planted-ran`)}"; exit 1`);
  assert.equal(sh(`ln -s "${prev}" "${home}/current" && chown -R ${USER} "${home}"`).status, 0);
  return { home, prev };
}

const owner = (path) => statSync(path).uid;

before(() => {
  if (skip) return;
  // Under /var/tmp and open to all, so the service user can walk to its home.
  root = mkdtempSync('/var/tmp/patch-system-install-');
  chmodSync(root, 0o755);
  mkdirSync(join(root, 'bin'), { mode: 0o755 });
  script(join(root, 'bin/systemctl'), 'exit 0');
  if (sh(`id ${USER}`).status !== 0) assert.equal(sh(`useradd --system ${USER}`).status, 0);
  uid = Number(sh(`id -u ${USER}`).stdout);
});
after(() => {
  if (!skip) rmSync(root, { recursive: true, force: true });
});

test('an install from before is converted, and its planted node never runs', { skip }, () => {
  const { home } = oldHome('converted');
  const out = install(home, fakeRelease('1.0.0', 0));
  assert.equal(out.status, 0, out.stdout + out.stderr);
  assert.ok(!existsSync(join(root, 'converted-planted-ran')));
  for (const p of ['', 'versions', 'versions/1.0.0', 'server.env'])
    assert.equal(owner(join(home, p)), 0, p);
  for (const d of ['data', 'downloads', 'logs', 'keys', '.cache'])
    assert.equal(owner(join(home, d)), uid, d);
  assert.equal(statSync(join(home, 'server.env')).mode & 0o777, 0o640);
  for (const p of ['', '/versions', '/versions/1.0.0', '/versions/1.0.0/web'])
    assert.notEqual(asUser(`touch "${home}${p}/planted"`).status, 0, p);
  assert.equal(asUser(`cat "${home}/server.env" "${home}/current/build-info.json"`).status, 0);
  assert.equal(asUser(`touch "${home}/data/ok" "${home}/logs/ok"`).status, 0);
});

test('a conversion whose release does not open leaves the old one running', { skip }, () => {
  const { home, prev } = oldHome('failed');
  const out = install(home, fakeRelease('1.0.1', 1));
  assert.notEqual(out.status, 0);
  assert.equal(readlinkSync(join(home, 'current')), prev, out.stdout + out.stderr);
  assert.equal(
    asUser(`test -r "${home}/current/build-info.json" && touch "${home}/data/ok"`).status,
    0,
  );
});
