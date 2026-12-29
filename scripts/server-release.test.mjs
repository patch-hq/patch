// The server release's installer and launcher (packages/server/release/), run
// for real against a fake release in a scratch install home.
//
// The point of the release is that the running app lives in its own home and
// never in a git checkout: on 2026-09-30 an agent's `git stash -u` in the box's
// checkout swept the live SPA (deploy/web-dist) and the update channel
// (deploy/downloads) into a stash, and prod served "route not found" for 14
// hours while /api/healthz said ok.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { writeWebBundle } from './build-server.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const TEMPLATE = join(here, '..', 'packages/server/release');

/** A release directory like build-server.mjs makes, whose server prints its env. */
function fakeRelease(root, release, gitSha = `sha${release.replace(/\./g, '')}`) {
  const dir = join(root, `patch-server-${release}`);
  mkdirSync(join(dir, 'server/dist'), { recursive: true });
  mkdirSync(join(dir, 'web'), { recursive: true });
  for (const f of ['patch-server', 'install', 'server.env.example']) {
    cpSync(join(TEMPLATE, f), join(dir, f));
  }
  writeFileSync(
    join(dir, 'server/dist/index.js'),
    "const k=['PATCH_DATA_DIR','PATCH_DOWNLOADS_DIR','PATCH_WEB_DIST','PATCH_VERSION','PATCH_GIT_SHA','PATCH_BUILT_AT','PATCH_SERVER_SHA','NODE_ENV'];" +
      'console.log(JSON.stringify(Object.fromEntries(k.map((n)=>[n,process.env[n]]))));\n',
  );
  // `patch-server key store`: a machine with a key store, unless the test says otherwise.
  mkdirSync(join(dir, 'server/dist/scripts'), { recursive: true });
  writeFileSync(
    join(dir, 'server/dist/scripts/key.js'),
    "if (process.env.FAKE_NO_KEY_STORE) { console.error('no key store here'); process.exit(Number(process.env.FAKE_NO_KEY_STORE)); } console.log('a key store');\n",
  );
  writeFileSync(
    join(dir, 'server/dist/scripts/check.js'),
    "console.log('patch-server check: ok');\n",
  );
  writeFileSync(join(dir, 'web/index.html'), '<script src="assets/index-abc.js"></script>');
  writeFileSync(
    join(dir, 'build-info.json'),
    JSON.stringify({
      release,
      version: release,
      gitSha,
      builtAt: '2026-10-01T00:00:00Z',
      serverSha: gitSha,
      web: { gitSha, bundle: 'assets/index-abc.js' },
    }),
  );
  return dir;
}

const install = (rel, home) =>
  spawnSync('sh', [join(rel, 'install'), '--home', home, '--no-service'], { encoding: 'utf8' });

function scratch() {
  const root = mkdtempSync(join(tmpdir(), 'patch-server-release-'));
  return { root, home: join(root, 'home') };
}

test('a first install needs no configuration: it writes server.env and carries on', () => {
  const { root, home } = scratch();
  const r = install(fakeRelease(root, '0.1.1'), home);
  assert.equal(r.status, 0, r.stderr);
  const env = readFileSync(join(home, 'server.env'), 'utf8');
  assert.doesNotMatch(env, /PATCH_INTERNAL_TOKEN=./, 'the server makes its own token (spec/01)');
  assert.doesNotMatch(env, /TELEGRAM/);
  assert.match(env, /^PORT=3970$/m);
  assert.match(env, /^HOST=127\.0\.0\.1$/m);
  assert.equal(statSync(join(home, 'server.env')).mode & 0o777, 0o600);
  assert.equal(basename(readlinkSync(join(home, 'current'))), '0.1.1');
});

test('--public-url and --host are written to a first install only', () => {
  const { root, home } = scratch();
  const rel = fakeRelease(root, '0.1.1');
  const r = spawnSync(
    'sh',
    [
      join(rel, 'install'),
      '--home',
      home,
      '--no-service',
      '--public-url',
      'https://patch.example',
      '--host',
      '0.0.0.0',
    ],
    { encoding: 'utf8' },
  );
  assert.equal(r.status, 0, r.stderr);
  const env = readFileSync(join(home, 'server.env'), 'utf8');
  assert.match(env, /^PATCH_PUBLIC_URL=https:\/\/patch\.example$/m);
  assert.match(env, /^HOST=0\.0\.0\.0$/m);
  // A later install does not rewrite what a person may have edited.
  spawnSync(
    'sh',
    [
      join(fakeRelease(root, '0.1.2'), 'install'),
      '--home',
      home,
      '--no-service',
      '--public-url',
      'https://other.example',
    ],
    { encoding: 'utf8' },
  );
  assert.match(
    readFileSync(join(home, 'server.env'), 'utf8'),
    /^PATCH_PUBLIC_URL=https:\/\/patch\.example$/m,
  );
});

test('an emptied PORT is refused, loudly', () => {
  const { root, home } = scratch();
  const rel = fakeRelease(root, '0.1.1');
  install(rel, home);
  writeFileSync(join(home, 'server.env'), 'PORT=\n');
  const r = install(rel, home);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /PORT is empty/);
});

test('--system is refused to anyone but root', { skip: process.getuid?.() === 0 }, () => {
  const { root, home } = scratch();
  const r = spawnSync(
    'sh',
    [join(fakeRelease(root, '0.1.1'), 'install'), '--home', home, '--system'],
    { encoding: 'utf8' },
  );
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /--system needs root/);
});

test("`patch-server local-secret` runs against a home with no server.env, as the desktop app's server has", () => {
  const { root, home } = scratch();
  const rel = fakeRelease(root, '0.1.1');
  mkdirSync(join(rel, 'server/dist/scripts'), { recursive: true });
  writeFileSync(
    join(rel, 'server/dist/scripts/local-secret.js'),
    'console.log(process.env.PATCH_DATA_DIR);\n',
  );
  mkdirSync(home, { recursive: true });
  const r = spawnSync('sh', [join(rel, 'patch-server'), 'local-secret'], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, PATCH_SERVER_HOME: home, PATCH_NODE: process.execPath },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), join(home, 'data'));
});

test('`patch-server pair` runs the pair script against the install, with server.env loaded', () => {
  const { root, home } = scratch();
  const rel = fakeRelease(root, '0.1.1');
  mkdirSync(join(rel, 'server/dist/scripts'), { recursive: true });
  writeFileSync(
    join(rel, 'server/dist/scripts/pair.js'),
    'console.log(JSON.stringify({ args: process.argv.slice(2), home: process.env.PATCH_SERVER_HOME, data: process.env.PATCH_DATA_DIR, url: process.env.PATCH_PUBLIC_URL }));\n',
  );
  spawnSync(
    'sh',
    [join(rel, 'install'), '--home', home, '--no-service', '--public-url', 'https://patch.example'],
    { encoding: 'utf8' },
  );
  const r = spawnSync(join(home, 'current/patch-server'), ['pair', '--json'], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH },
  });
  assert.equal(r.status, 0, r.stderr);
  const seen = JSON.parse(r.stdout);
  assert.deepEqual(seen.args, ['--json']);
  assert.equal(seen.url, 'https://patch.example');
  assert.ok(seen.data.endsWith('/home/data'));
  assert.ok(seen.home.endsWith('/home'));
});

test('installs into versions/, points current at it, and lays out the home', () => {
  const { root, home } = scratch();
  const rel = fakeRelease(root, '0.1.1');
  install(rel, home);
  const r = install(rel, home);
  assert.equal(r.status, 0, r.stderr);
  for (const d of ['data', 'downloads', 'logs', 'versions/0.1.1/web']) {
    assert.ok(existsSync(join(home, d)), d);
  }
  assert.equal(basename(readlinkSync(join(home, 'current'))), '0.1.1');
});

/** Install as on a machine of kind `os`, whose release answers `key store` with exit code `noKeyStore` (0: it has one). */
function installOn(os, rel, home, noKeyStore = 0) {
  const bin = join(dirname(home), 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'uname'), `#!/bin/sh\necho ${os}\n`, { mode: 0o755 });
  return spawnSync('sh', [join(rel, 'install'), '--home', home, '--no-service'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      ...(noKeyStore ? { FAKE_NO_KEY_STORE: String(noKeyStore) } : {}),
    },
  });
}
const keyDirLines = (home) =>
  readFileSync(join(home, 'server.env'), 'utf8')
    .split('\n')
    .filter((l) => l.startsWith('PATCH_KEY_DIR='));

test('a Linux machine with no key store is given a key folder beside data/, named in server.env, once', () => {
  const { root, home } = scratch();
  const rel = fakeRelease(root, '0.1.1');
  const r = installOn('Linux', rel, home, 3);
  assert.equal(r.status, 0, r.stderr);
  const keys = join(realpathSync(home), 'keys');
  assert.deepEqual(keyDirLines(home), [`PATCH_KEY_DIR=${keys}`]);
  assert.equal(statSync(keys).mode & 0o777, 0o700);
  assert.ok(!keys.startsWith(join(realpathSync(home), 'data')));
  assert.match(r.stdout, /no key store/);
  // An upgrade, and a machine that has since gained a store: the setting stands, and is not asked about again.
  assert.equal(installOn('Linux', fakeRelease(root, '0.1.2'), home, 3).status, 0);
  assert.equal(installOn('Linux', fakeRelease(root, '0.1.3'), home).status, 0);
  assert.deepEqual(keyDirLines(home), [`PATCH_KEY_DIR=${keys}`]);
});

test('a Linux machine with a key store, and any Mac, is left alone', () => {
  const { root, home } = scratch();
  const r = installOn('Linux', fakeRelease(root, '0.1.1'), home);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(keyDirLines(home), []);
  assert.ok(!existsSync(join(home, 'keys')));
  const mac = scratch();
  assert.equal(installOn('Darwin', fakeRelease(mac.root, '0.1.1'), mac.home, 3).status, 0);
  assert.deepEqual(keyDirLines(mac.home), []);
});

test('keys already held as systemd credentials are never orphaned by a change of store', () => {
  const { root, home } = scratch();
  mkdirSync(join(home, 'keys'), { recursive: true });
  writeFileSync(join(home, 'keys/abc123.cred'), 'x');
  const r = installOn('Linux', fakeRelease(root, '0.1.1'), home, 3);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /systemd credentials .* can no longer read/);
  assert.deepEqual(keyDirLines(home), []);
});

test('a release that cannot say which key store it has stops the install', () => {
  const { root, home } = scratch();
  const r = installOn('Linux', fakeRelease(root, '0.1.1'), home, 1);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /could not ask the release for its key store/);
  assert.deepEqual(keyDirLines(home), []);
});

test('an upgrade swaps current and keeps the release it replaced, which the old server runs from', () => {
  const { root, home } = scratch();
  install(fakeRelease(root, '0.1.1'), home);
  for (const v of ['0.1.1', '0.1.2', '0.1.3', '0.1.4', '0.1.5']) {
    const r = install(fakeRelease(root, v), home);
    assert.equal(r.status, 0, r.stderr);
  }
  assert.equal(basename(readlinkSync(join(home, 'current'))), '0.1.5');
  assert.deepEqual(readdirSync(join(home, 'versions')).sort(), ['0.1.4', '0.1.5']);
});

const installAsync = (rel, home) =>
  new Promise((resolve) => {
    const c = spawn('sh', [join(rel, 'install'), '--home', home, '--no-service'], {
      encoding: 'utf8',
    });
    let err = '';
    c.stderr.on('data', (d) => (err += d));
    c.on('close', (status) => resolve({ status, stderr: err }));
  });

const isComplete = (dir) =>
  ['server/dist/index.js', 'web/index.html', 'build-info.json'].every((f) =>
    existsSync(join(dir, f)),
  );

test('two concurrent installs of the same release leave a complete release behind current', async () => {
  // 7 Oct: two deploys built the same release and installed together; one's
  // rm/mv deleted the other's tree and `current` pointed at half a release.
  for (let round = 0; round < 5; round++) {
    const { root, home } = scratch();
    const a = fakeRelease(join(root, 'a'), '0.1.9');
    const b = fakeRelease(join(root, 'b'), '0.1.9');
    const rs = await Promise.all([
      installAsync(a, home),
      installAsync(b, home),
      installAsync(a, home),
    ]);
    for (const r of rs) assert.equal(r.status, 0, r.stderr);
    assert.ok(isComplete(join(home, 'current')), 'current resolves to a complete release');
    assert.ok(isComplete(join(home, 'versions/0.1.9')));
    assert.deepEqual(readdirSync(join(home, 'versions')), ['0.1.9'], 'no staging dirs left behind');
  }
});

test('an incomplete release is refused before current is touched', () => {
  const { root, home } = scratch();
  install(fakeRelease(root, '0.1.1'), home);
  const bad = fakeRelease(root, '0.1.2');
  rmSync(join(bad, 'web'), { recursive: true });
  const r = install(bad, home);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /not a complete release/);
  assert.equal(basename(readlinkSync(join(home, 'current'))), '0.1.1');
  assert.ok(!existsSync(join(home, 'versions/0.1.2')));
});

test('the launcher runs the release against the home, stamped from build-info', () => {
  const { root, home } = scratch();
  install(fakeRelease(root, '0.1.7', 'abc1234'), home);
  install(fakeRelease(root, '0.1.7', 'abc1234'), home);
  const r = spawnSync(join(home, 'current/patch-server'), [], {
    encoding: 'utf8',
    env: { ...process.env, PATCH_SERVER_HOME: home, PATCH_NODE: process.execPath },
  });
  assert.equal(r.status, 0, r.stderr);
  const env = JSON.parse(r.stdout);
  const real = join(dirname(readlinkSync(join(home, 'current'))), '0.1.7');
  assert.ok(env.PATCH_DATA_DIR.endsWith('/home/data'));
  assert.ok(env.PATCH_DOWNLOADS_DIR.endsWith('/home/downloads'));
  assert.ok(env.PATCH_WEB_DIST.endsWith(`${basename(real)}/web`));
  assert.equal(env.PATCH_VERSION, '0.1.7');
  assert.equal(env.PATCH_GIT_SHA, 'abc1234');
  assert.equal(env.NODE_ENV, 'production');
});

test('`patch-server check` runs in the environment the boot gets', () => {
  const { root, home } = scratch();
  const rel = fakeRelease(root, '0.1.8', 'def5678');
  cpSync(join(rel, 'server/dist/index.js'), join(rel, 'server/dist/scripts/check.js'));
  install(rel, home);
  install(rel, home);
  const run = (args) =>
    JSON.parse(
      spawnSync(join(home, 'current/patch-server'), args, {
        encoding: 'utf8',
        env: { ...process.env, PATCH_SERVER_HOME: home, PATCH_NODE: process.execPath },
      }).stdout,
    );
  assert.deepEqual(run(['check']), run([]));
});

test('the server starts closed to the debugger a signal opens, and `check` tries the same Node', () => {
  const { root, home } = scratch();
  const rel = fakeRelease(root, '0.1.9');
  for (const f of ['index.js', 'scripts/check.js'])
    writeFileSync(join(rel, 'server/dist', f), 'console.log(process.execArgv.join());\n');
  install(rel, home);
  for (const args of [[], ['check']]) {
    const r = spawnSync(join(home, 'current/patch-server'), args, {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, PATCH_SERVER_HOME: home, PATCH_NODE: process.execPath },
    });
    assert.equal(r.stdout.trim(), '--disable-sigusr1', r.stderr);
  }
});

test('the launcher refuses to run outside the unit (no home, no node)', () => {
  const { root, home } = scratch();
  install(fakeRelease(root, '0.1.1'), home);
  install(fakeRelease(root, '0.1.1'), home);
  const env = { ...process.env };
  delete env.PATCH_SERVER_HOME;
  delete env.PATCH_NODE;
  const r = spawnSync(join(home, 'current/patch-server'), [], { encoding: 'utf8', env });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /PATCH_SERVER_HOME is not set/);
});

test('the build describes the web files the release serves, as its own server lists them', async () => {
  const built = join(here, '..', 'packages/server');
  assert.ok(existsSync(join(built, 'dist/web-bundle.js')), 'build @patch/server before this test');
  const { root } = scratch();
  const dir = join(root, 'patch-server-1.1.42');
  mkdirSync(join(dir, 'web/assets'), { recursive: true });
  symlinkSync(built, join(dir, 'server'));
  const files = {
    'assets/index-abc.js': 'console.log(1)',
    'index.html': '<script src="assets/index-abc.js"></script>',
    'version.json': JSON.stringify({ version: '1.1.42', gitSha: 'abc1234', builtAt: 'now' }),
  };
  for (const [path, body] of Object.entries(files)) writeFileSync(join(dir, 'web', path), body);

  const file = await writeWebBundle({ dir, out: root });
  assert.equal(file, join(root, 'web-bundle.json'));
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), {
    version: '1.1.42',
    files: Object.entries(files).map(([path, body]) => ({
      path,
      bytes: Buffer.byteLength(body),
      sha256: createHash('sha256').update(body).digest('hex'),
    })),
  });

  rmSync(join(dir, 'web/version.json'));
  await assert.rejects(writeWebBundle({ dir, out: root }), /no stamped web build/);
});
