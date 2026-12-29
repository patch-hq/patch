// The installer asking the new release whether it can run here (`patch-server check`), run for
// real with a stub systemctl and curl (a laptop must not restart a real unit). The stub curl
// answers /api/healthz with whatever release `current` points at, as a restart would.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
  readlinkSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const TEMPLATE = join(here, '..', 'packages/server/release');

// What the release's check script records when it runs: where it is, what `current` is, and
// what the launcher loaded from server.env for it. It then says `says` and exits `exit`.
function fakeRelease(root, release, { exit = 0, says = 'patch-server check: ok' } = {}) {
  const dir = join(root, 'rel', `patch-server-${release}`);
  mkdirSync(join(dir, 'server/dist/scripts'), { recursive: true });
  mkdirSync(join(dir, 'web'), { recursive: true });
  for (const f of ['patch-server', 'install', 'server.env.example'])
    cpSync(join(TEMPLATE, f), join(dir, f));
  writeFileSync(join(dir, 'server/dist/index.js'), '\n');
  writeFileSync(join(dir, 'web/index.html'), '<div id="root"></div>');
  // What the installer asks for the key store before it switches.
  writeFileSync(join(dir, 'server/dist/scripts/key.js'), "console.log('a test key store');\n");
  writeFileSync(
    join(dir, 'server/dist/scripts/check.js'),
    `const fs = require('fs'), path = require('path');
const home = process.env.PATCH_SERVER_HOME;
let current = null;
try { current = fs.readlinkSync(path.join(home, 'current')); } catch {}
fs.appendFileSync(path.join(home, 'check.log'), JSON.stringify({
  release: '${release}', ranFrom: path.resolve(__dirname, '../../..'), current, serverHome: process.env.PATCH_SERVER_HOME,
  launcherMode: fs.statSync(path.join(__dirname, '../../../patch-server')).mode,
  homeMode: fs.statSync(home).mode,
  stdinIsNull: fs.fstatSync(0).isCharacterDevice(),
}) + '\\n');
console.${exit === 0 ? 'log' : 'error'}(${JSON.stringify(says)});
process.exit(${exit});
`,
  );
  const sha = `sha${release.replace(/\./g, '')}`;
  writeFileSync(
    join(dir, 'build-info.json'),
    JSON.stringify({ release, version: release, gitSha: sha, builtAt: 'now', serverSha: 'srv' }),
  );
  writeFileSync(join(dir, 'package.json'), '{"type":"commonjs"}');
  return dir;
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'patch-install-check-'));
  const home = join(root, 'home');
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  const stub = (name, body) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  // The service path is Linux's; a Mac only prepares one.
  stub('uname', 'if [ "$1" = -s ]; then echo Linux; else exec /usr/bin/uname "$@"; fi');
  // A system install is root's: these stand in for root, su, setsid and chown, so it can be run as anyone.
  stub('id', 'if [ "$1" = -u ]; then echo 0; else exec /usr/bin/id "$@"; fi');
  stub('su', 'exec /bin/sh -c "$5"');
  stub(
    'setsid',
    `echo "$*" >> "${join(root, 'setsid.log')}"\n[ "$1" = --wait ] && shift\nexec "$@"`,
  );
  stub('chown', 'exit 0');
  stub('systemctl', `echo "$*" >> "${join(root, 'systemctl.log')}"`);
  stub(
    'curl',
    `sha=$(sed -n 's/.*"gitSha":"\\([^"]*\\)".*/\\1/p' "${home}/current/build-info.json")\nprintf '{"gitSha":"%s"}' "$sha"`,
  );
  return { root, home };
}

const installEnv = (root) => ({
  ...process.env,
  PATH: `${join(root, 'bin')}:${process.env.PATH}`,
  XDG_CONFIG_HOME: join(root, 'config'),
});

function install(root, home, rel, { system = false, umask = '022' } = {}) {
  const args = ['--home', home, ...(system ? ['--system', '--no-service'] : [])];
  return spawnSync(
    'sh',
    ['-c', `umask ${umask}; exec "$@"`, 'sh', 'sh', join(rel, 'install'), ...args],
    {
      encoding: 'utf8',
      env: installEnv(root),
    },
  );
}

const checks = (home) =>
  readFileSync(join(home, 'check.log'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
const systemctlLog = (root) =>
  existsSync(join(root, 'systemctl.log')) ? readFileSync(join(root, 'systemctl.log'), 'utf8') : '';

test('a release that cannot run is refused with one reason, and nothing moves', () => {
  const { root, home } = setup();
  assert.equal(install(root, home, fakeRelease(root, '1.0.1')).status, 0);
  const before = systemctlLog(root);
  const bad = install(
    root,
    home,
    fakeRelease(root, '1.0.2', { exit: 1, says: 'patch-server check: database is at schema 9' }),
  );
  assert.notEqual(bad.status, 0);
  assert.match(
    bad.stderr,
    /release 1\.0\.2 cannot run here, so nothing was changed: database is at schema 9/,
  );
  assert.equal(basename(readlinkSync(join(home, 'current'))), '1.0.1');
  assert.deepEqual(readdirSync(join(home, 'versions')), ['1.0.1'], 'no copy of it is left');
  assert.equal(systemctlLog(root), before, 'nothing was stopped, started or restarted');
});

test('the reason is the checks own last line, not what else it printed', () => {
  const { root, home } = setup();
  install(root, home, fakeRelease(root, '1.0.1'));
  const loud = fakeRelease(root, '1.0.2', {
    exit: 1,
    says: 'a stack trace naming SECRETMARKER\npatch-server check: database is at schema 9\n    at somewhere (file.js:1)',
  });
  const r = install(root, home, loud);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /nothing was changed: database is at schema 9\n/);
  assert.doesNotMatch(r.stdout + r.stderr, /SECRETMARKER/);
});

test('a check that says nothing of its own is refused without passing its output on', () => {
  const { root, home } = setup();
  install(root, home, fakeRelease(root, '1.0.1'));
  const r = install(root, home, fakeRelease(root, '1.0.2', { exit: 1, says: 'SECRETMARKER' }));
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /it gave no reason/);
  assert.doesNotMatch(r.stdout + r.stderr, /SECRETMARKER/);
});

test('server.env is data: a line a shell would run or choke on is neither run nor printed', () => {
  const { root, home } = setup();
  install(root, home, fakeRelease(root, '1.0.1'));
  const env = join(home, 'server.env');
  writeFileSync(
    env,
    `${readFileSync(env, 'utf8')}\nBROKEN=abc SECRETMARKER\nSPACED=a b & c; $(touch ${join(root, 'PWNED')})\n`,
  );
  const r = install(root, home, fakeRelease(root, '1.0.2'));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(existsSync(join(root, 'PWNED')), false);
  assert.doesNotMatch(r.stdout + r.stderr, /SECRETMARKER/);
  assert.equal(basename(readlinkSync(join(home, 'current'))), '1.0.2');
});

test('a release that can run is switched to, after the check, and the one it replaces stays', () => {
  const { root, home } = setup();
  install(root, home, fakeRelease(root, '1.0.1'));
  install(root, home, fakeRelease(root, '1.0.2'));
  const r = install(root, home, fakeRelease(root, '1.0.3'));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(basename(readlinkSync(join(home, 'current'))), '1.0.3');
  assert.deepEqual(readdirSync(join(home, 'versions')).sort(), ['1.0.2', '1.0.3']);
  assert.match(systemctlLog(root), /restart patch-server/);
  const last = checks(home).at(-1);
  assert.match(
    last.ranFrom,
    /versions\/1\.0\.3\.new\.\d+$/,
    'it ran on the copy, before it was put in place',
  );
  assert.match(last.current, /versions\/1\.0\.2$/, 'current had not moved when it ran');
});

test('what installs that were cut off left in versions/ goes with the old releases', () => {
  const { root, home } = setup();
  install(root, home, fakeRelease(root, '1.0.2'));
  for (const d of ['1.0.1.new.4242', '1.0.1.old.4242']) mkdirSync(join(home, 'versions', d));
  assert.equal(install(root, home, fakeRelease(root, '1.0.3')).status, 0);
  assert.deepEqual(readdirSync(join(home, 'versions')).sort(), ['1.0.2', '1.0.3']);
});

test('an install stopped part way says so, moves nothing, and lets the next one run', async () => {
  const { root, home } = setup();
  install(root, home, fakeRelease(root, '1.0.2'));
  const rel = fakeRelease(root, '1.0.3');
  const playwright = join(rel, 'server/node_modules/playwright');
  mkdirSync(playwright, { recursive: true });
  // A download that hangs: it says it has started, and never ends.
  writeFileSync(join(playwright, 'cli.js'), "console.log('HUNG'); setInterval(() => {}, 1000);\n");
  const child = spawn('sh', [join(rel, 'install'), '--home', home], {
    detached: true,
    env: installEnv(root),
  });
  let [out, err] = ['', ''];
  child.stderr.on('data', (d) => (err += d));
  child.stdout.on('data', (d) => {
    out += d;
    if (out.includes('HUNG')) process.kill(-child.pid, 'SIGTERM');
  });
  const [code] = await once(child, 'close');
  assert.equal(code, 1);
  assert.match(err, /install: stopped before it finished\n$/);
  assert.equal(basename(readlinkSync(join(home, 'current'))), '1.0.2');
  assert.ok(!existsSync(join(home, 'install.lock')));
});

for (const system of [false, true])
  test(`${system ? '--system: ' : ''}every install grants Chromium its sandbox, and one that cannot still lands`, () => {
    const { root, home } = setup();
    for (const [release, exit] of [
      ['1.0.1', 0],
      ['1.0.2', 1],
    ]) {
      const rel = fakeRelease(root, release);
      mkdirSync(join(rel, 'server/node_modules/playwright'), { recursive: true });
      writeFileSync(
        join(rel, 'server/node_modules/playwright/cli.js'),
        "console.log('DOWNLOADED for ' + process.env.HOME);\n",
      );
      writeFileSync(
        join(rel, 'server/dist/scripts/chromium-sandbox.js'),
        `console.log('GRANTED for ' + process.env.HOME); process.exit(${exit});\n`,
      );
      const r = install(root, home, rel, { system });
      assert.equal(r.status, 0, r.stderr);
      const [, downloadedFor] = /DOWNLOADED for (.+)/.exec(r.stdout);
      assert.ok(r.stdout.includes(`GRANTED for ${downloadedFor}\n`), r.stdout);
      assert.equal(/WARNING: chromium cannot start its sandbox/.test(r.stderr), exit === 1);
      assert.equal(basename(readlinkSync(join(home, 'current'))), release);
    }
  });

test('a first install is checked too, against the home it is installing', () => {
  const { root, home } = setup();
  const r = install(root, home, fakeRelease(root, '1.0.1'));
  assert.equal(r.status, 0, r.stderr);
  const [only] = checks(home);
  assert.equal(only.current, null);
  assert.equal(realpathSync(only.serverHome), realpathSync(home));
});

test('a first install that cannot run leaves no release and starts nothing', () => {
  const { root, home } = setup();
  const r = install(root, home, fakeRelease(root, '1.0.1', { exit: 1 }));
  assert.notEqual(r.status, 0);
  assert.equal(existsSync(join(home, 'current')), false);
  assert.equal(systemctlLog(root), '');
});

test('re-installing the current release checks it where it stands', () => {
  const { root, home } = setup();
  install(root, home, fakeRelease(root, '1.0.1'));
  const placed = realpathSync(join(home, 'versions', '1.0.1'));
  const r = spawnSync('sh', [join(placed, 'install'), '--home', home], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${join(root, 'bin')}:${process.env.PATH}`,
      XDG_CONFIG_HOME: join(root, 'config'),
    },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(checks(home).at(-1).ranFrom, placed);
});

test('a unit that runs another home is left alone, and nothing is stopped or restarted', () => {
  const { root, home } = setup();
  const unitDir = join(root, 'config', 'systemd', 'user');
  mkdirSync(unitDir, { recursive: true });
  const unit = `[Service]\nEnvironment="PATCH_SERVER_HOME=${join(root, 'live')}"\n`;
  writeFileSync(join(unitDir, 'patch-server.service'), unit);
  const r = install(root, home, fakeRelease(root, '1.0.1'));
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /refusing to replace it/);
  assert.equal(readFileSync(join(unitDir, 'patch-server.service'), 'utf8'), unit);
  assert.equal(existsSync(join(root, 'systemctl.log')), false);
});

test('a refusal that comes after the check still leaves current where it was', () => {
  const { root, home } = setup();
  assert.equal(install(root, home, fakeRelease(root, '1.0.1')).status, 0);
  const unitFile = join(root, 'config', 'systemd', 'user', 'patch-server.service');
  writeFileSync(unitFile, `[Service]\nEnvironment="PATCH_SERVER_HOME=${join(root, 'live')}"\n`);
  const before = systemctlLog(root);
  const r = install(root, home, fakeRelease(root, '1.0.2'));
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /refusing to replace it/);
  assert.equal(basename(readlinkSync(join(home, 'current'))), '1.0.1');
  assert.equal(systemctlLog(root), before);
});

// Every file and folder of a release owned by its unpacker alone, as root's umask 077 leaves them.
function lockDown(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) lockDown(path);
    const runs = entry.isDirectory() || statSync(path).mode & 0o100;
    chmodSync(path, runs ? 0o700 : 0o600);
  }
  chmodSync(dir, 0o700);
}

test('--system: the check runs apart from the terminal, and a restrictive umask cannot lock the service user out', () => {
  const { root, home } = setup();
  const rel = fakeRelease(root, '1.0.1');
  lockDown(rel);
  const r = install(root, home, rel, { system: true, umask: '077' });
  assert.equal(r.status, 0, r.stderr);
  const [ran] = checks(home);
  assert.equal(
    ran.launcherMode & 0o050,
    0o050,
    "the release is readable by the service user's group",
  );
  assert.equal(ran.homeMode & 0o010, 0o010, "the home can be entered by the service user's group");
  assert.equal(ran.launcherMode & 0o007, 0, 'and not by anyone else');
  assert.equal(ran.homeMode & 0o007, 0, 'and not by anyone else');
  assert.equal(ran.stdinIsNull, true);
  assert.match(readFileSync(join(root, 'setsid.log'), 'utf8'), /^--wait /m);
});
