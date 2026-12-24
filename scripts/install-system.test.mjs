// The --system installer under a real root: what root runs on an upgrade must
// not be a file the service's user could have written. It makes a user and
// writes systemd units, so it runs only on a throwaway CI box (the
// `root-install` job); systemctl and curl are stubs, except in the last test,
// which runs the unit under the box's real systemd.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readlinkSync } from 'node:fs';
import { readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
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
  writeFileSync(
    join(dir, 'server/dist/index.js'),
    "console.log('started as ' + process.getuid());\nsetInterval(() => {}, 1e6);\n",
  );
  writeFileSync(join(dir, 'server/dist/scripts/key.js'), "console.log('a key store');\n");
  writeFileSync(join(dir, 'web/index.html'), '<div id="root"></div>');
  // What the installer asks before it switches. It refuses to pass as root.
  writeFileSync(
    join(dir, 'server/dist/scripts/check.js'),
    `if (process.getuid() === 0) { console.error('patch-server check: ran as root'); process.exit(1); }
if (${checkExit}) console.error('patch-server check: database is at schema 9');
process.exit(${checkExit});\n`,
  );
  const gitSha = `sha${release.replace(/\./g, '')}`;
  const info = { release, version: release, gitSha, builtAt: 'now', serverSha: gitSha };
  writeFileSync(join(dir, 'build-info.json'), JSON.stringify(info));
  return dir;
}

function install(home, rel, umask = '022') {
  script(
    join(root, 'bin/curl'),
    `sha=$(sed -n 's/.*"gitSha":"\\([^"]*\\)".*/\\1/p' "${home}/current/build-info.json")\nprintf '{"gitSha":"%s"}' "$sha"`,
  );
  // One unit per box: the last case's names its own home.
  rmSync('/etc/systemd/system/patch-server.service', { force: true });
  const args = [join(rel, 'install'), '--system', '--user', USER, '--home', home];
  return spawnSync('sh', ['-c', `umask ${umask}; exec sh "$@"`, 'sh', ...args], {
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
  for (const p of ['', 'versions', 'versions/0.9.0', 'versions/1.0.0', 'server.env'])
    assert.equal(owner(join(home, p)), 0, p);
  for (const d of ['data', 'downloads', 'logs', 'keys', '.cache'])
    assert.equal(owner(join(home, d)), uid, d);
  assert.equal(statSync(join(home, 'server.env')).mode & 0o777, 0o640);
  for (const p of [
    '',
    '/versions',
    '/versions/0.9.0/web',
    '/versions/1.0.0',
    '/versions/1.0.0/web',
  ])
    assert.notEqual(asUser(`touch "${home}${p}/planted"`).status, 0, p);
  assert.equal(asUser(`cat "${home}/server.env" "${home}/current/build-info.json"`).status, 0);
  assert.equal(asUser(`touch "${home}/data/ok" "${home}/logs/ok"`).status, 0);
});

test('a first install under a strict umask still passes the check', { skip }, () => {
  const home = join(root, 'strict');
  const rel = fakeRelease('1.0.6', 0);
  assert.equal(sh(`chmod -R u=rwX,go= "${rel}"`).status, 0);
  const out = install(home, rel, '077');
  assert.equal(out.status, 0, out.stdout + out.stderr);
  assert.equal(readlinkSync(join(home, 'current')), join(home, 'versions', '1.0.6'));
  assert.equal(asUser(`cat "${home}/server.env" "${home}/current/build-info.json"`).status, 0);
});

test('a release the check refuses changes nothing that is running', { skip }, () => {
  const { home, prev } = oldHome('failed');
  script(join(root, 'bin/systemctl'), `echo "$*" >> "${join(root, 'systemctl.log')}"`);
  try {
    const out = install(home, fakeRelease('1.0.1', 1));
    assert.notEqual(out.status, 0);
    assert.match(out.stderr, /cannot run here, so nothing was changed: database is at schema 9\n/);
    assert.equal(readlinkSync(join(home, 'current')), prev, out.stdout + out.stderr);
    assert.ok(!existsSync(join(home, 'versions', '1.0.1')));
    assert.ok(!existsSync('/etc/systemd/system/patch-server.service'));
    assert.ok(!existsSync(join(root, 'systemctl.log')), 'nothing was stopped or restarted');
    assert.equal(
      asUser(`test -r "${home}/current/build-info.json" && touch "${home}/data/ok"`).status,
      0,
    );
  } finally {
    script(join(root, 'bin/systemctl'), 'exit 0');
  }
});

/** A file only root may write, for a planted link to aim at. */
function canary(name) {
  const path = join(root, name);
  writeFileSync(path, 'untouched\n', { mode: 0o644 });
  return path;
}

const BAD_ENV = [
  'PORT=3970 -o /etc/x',
  'PORT=70000',
  'HOST=127.0.0.1 -o x',
  'PATCH_SOCKET=/run/systemd/x.sock',
  'PATCH_SOCKET=/etc/patch.sock',
  'PATCH_SOCKET=/run/patch/../systemd/x.sock',
  'PATCH_SOCKET=/run/patch/sub/x.sock',
  'PATCH_SOCKET=/run/patch/x.sock -o /etc/x',
];

BAD_ENV.forEach((line, n) => {
  test(`server.env saying ${line} is refused and the old release stays`, { skip }, () => {
    const { home, prev } = oldHome(`env${n}`);
    writeFileSync(join(home, 'server.env'), `PORT=3970\nHOST=127.0.0.1\n${line}\n`);
    const out = install(home, fakeRelease('1.0.2', 0));
    assert.notEqual(out.status, 0);
    assert.match(out.stderr, new RegExp(`${line.split('=')[0]} in `));
    assert.equal(readlinkSync(join(home, 'current')), prev);
    assert.ok(!existsSync('/etc/systemd/system/patch-server.service'));
  });
});

test('links the service user left are not followed by root', { skip }, () => {
  const { home } = oldHome('links');
  const downloads = join(root, 'downloads-canary');
  mkdirSync(downloads);
  assert.equal(asUser(`ln -s "${downloads}" "${home}/downloads"`).status, 0);
  const out = install(home, fakeRelease('1.0.3', 0));
  assert.equal(out.status, 0, out.stdout + out.stderr);
  assert.equal(owner(downloads), 0, downloads);
});

test('a server.env that is a link stops the install', { skip }, () => {
  const { home, prev } = oldHome('envlink');
  const target = canary('env-canary');
  assert.equal(asUser(`ln -s "${target}" "${home}/server.env"`).status, 0);
  const out = install(home, fakeRelease('1.0.4', 0));
  assert.notEqual(out.status, 0);
  assert.equal(owner(target), 0);
  assert.equal(readFileSync(target, 'utf8'), 'untouched\n');
  assert.equal(readlinkSync(join(home, 'current')), prev);
});

test('the real unit writes nothing through a link planted as its log', { skip }, async () => {
  const { home } = oldHome('unit');
  rmSync('/etc/systemd/system/patch-server.service', { force: true });
  const rel = fakeRelease('1.0.5', 0);
  const args = ['--system', '--no-start', '--user', USER, '--home', home];
  // The test harness refuses the box's service manager by name; this one test
  // is here to drive it, so it puts the real one first on PATH.
  const real = join(root, 'real');
  mkdirSync(real);
  symlinkSync('/usr/bin/systemctl', join(real, 'systemctl'));
  const env = { ...process.env, PATH: `${real}:${process.env.PATH}` };
  const out = spawnSync('sh', [join(rel, 'install'), ...args], { encoding: 'utf8', env });
  assert.equal(out.status, 0, out.stdout + out.stderr);
  const log = join(home, 'logs/server.log');
  const target = canary('log-canary');
  const absent = join(root, 'log-absent');
  const state = () => sh('journalctl -u patch-server --no-pager -n 30').stdout;
  const settle = () => new Promise((done) => setTimeout(done, 2000));
  try {
    for (const aim of [target, absent]) {
      assert.equal(asUser(`ln -sfn "${aim}" "${log}"`).status, 0);
      assert.equal(sh('/usr/bin/systemctl restart patch-server').status, 0, state());
      await settle();
      sh('/usr/bin/systemctl stop patch-server; /usr/bin/systemctl reset-failed patch-server');
    }
    assert.equal(readFileSync(target, 'utf8'), 'untouched\n');
    assert.ok(!existsSync(absent));
    assert.equal(asUser(`rm "${log}"`).status, 0);
    assert.equal(sh('/usr/bin/systemctl start patch-server').status, 0, state());
    await settle();
    assert.match(readFileSync(log, 'utf8'), new RegExp(`started as ${uid}`), state());
    assert.equal(owner(log), uid);
  } finally {
    sh('/usr/bin/systemctl stop patch-server patch-server.socket');
    rmSync('/etc/systemd/system/patch-server.service', { force: true });
    rmSync('/etc/systemd/system/patch-server.socket', { force: true });
    sh('/usr/bin/systemctl daemon-reload');
  }
});
