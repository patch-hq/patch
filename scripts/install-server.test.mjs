// The one-command server installer (packages/server/release/install-server.sh),
// run for real against a fake release, signed by a throwaway key and served from
// a file:// URL.
//
// What a laptop cannot do is issue a certificate or write /etc/systemd, so those
// halves are covered by what the script PRODUCES (the Caddyfile it would write,
// the refusals it makes) and by a real run of the rest in --user-mode.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { RELEASE_TEMPLATE, writeInstallChannel } from './build-server.mjs';
import {
  TOOLS_WITHOUT_SSH_KEYGEN,
  embeddedKey,
  pathOf,
  throwawaySigner,
  trusting,
} from './lib/release-fixture.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const TEMPLATE = join(here, '..', 'packages/server/release');
const SCRIPT = join(TEMPLATE, 'install-server.sh');

const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

/**
 * A signed release under `root`: the server tarball, and a Node build that is this
 * machine's own Node, pinned by `nodeSha256` (its real digest unless one is given).
 */
async function fakeRelease(
  root,
  { release = '0.1.1', nodeSha256, stable = false, stableKey } = {},
) {
  const signer = throwawaySigner(root);
  const assets = join(root, 'assets');
  const dir = join(root, 'build', `patch-server-${release}`);
  mkdirSync(assets);
  mkdirSync(join(dir, 'server/dist/scripts'), { recursive: true });
  mkdirSync(join(dir, 'web'), { recursive: true });
  for (const f of RELEASE_TEMPLATE) cpSync(join(TEMPLATE, f), join(dir, f));
  // `patch-server key store`: a machine with a key store, unless the test says otherwise.
  writeFileSync(
    join(dir, 'server/dist/scripts/key.js'),
    "if (process.env.FAKE_NO_KEY_STORE) { console.error('no key store here'); process.exit(Number(process.env.FAKE_NO_KEY_STORE)); } console.log('a key store');\n",
  );
  writeFileSync(join(dir, 'server/dist/index.js'), 'console.log("up")\n');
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
      gitSha: 'abc1234',
      builtAt: 'x',
      serverSha: 'abc1234',
    }),
  );
  const tar = (out, from, name) =>
    assert.equal(spawnSync('tar', ['-czf', out, '-C', from, name]).status, 0);
  const tarball = join(assets, 'patch-server.tar.gz');
  tar(tarball, join(root, 'build'), `patch-server-${release}`);

  mkdirSync(join(root, 'node-build/node-fake/bin'), { recursive: true });
  writeFileSync(
    join(root, 'node-build/node-fake/bin/node'),
    `#!/bin/sh\nexec "${process.execPath}" "$@"\n`,
  );
  chmodSync(join(root, 'node-build/node-fake/bin/node'), 0o755);
  const node = join(root, 'node.tar.gz');
  tar(node, join(root, 'node-build'), 'node-fake');

  // sign-release.mjs signs a release only with a host build in it.
  writeFileSync(join(assets, 'host.tar.gz'), 'host');
  writeFileSync(
    join(assets, 'host-latest-linux-x64.json'),
    JSON.stringify({
      version: release,
      artifacts: [
        { target: 'linux-x64', file: 'host.tar.gz', sha256: sha256(join(assets, 'host.tar.gz')) },
      ],
    }),
  );
  const pin = { url: `file://${node}`, sha256: nodeSha256 ?? sha256(node) };
  await signer.sign(assets, {
    version: release,
    thirdParty: { 'node-linux-x64': pin, 'node-linux-arm64': pin },
  });
  if (stable) signer.promote(assets);
  return {
    assets,
    url: `file://${tarball}`,
    script: trusting(SCRIPT, root, signer.publicKey, stableKey ?? signer.stablePublicKey),
  };
}

const run = (args, env = {}, script = SCRIPT) =>
  spawnSync('sh', [script, ...args], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: env.HOME ?? '/nonexistent', ...env },
  });

/** Installs `release` into a home under `root` as a normal user, with no service. */
const install = (root, release, env = {}) =>
  run(
    ['--user-mode', '--no-service', '--release-url', release.url, '--home', join(root, 'home')],
    { HOME: root, ...env },
    release.script,
  );

test('--print-caddyfile names the domain it was given and proxies to the server', () => {
  const r = run([
    '--domain',
    'patch.example.com',
    '--email',
    'me@example.com',
    '--print-caddyfile',
  ]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /email me@example\.com/);
  assert.match(r.stdout, /^patch\.example\.com \{$/m);
  assert.match(r.stdout, /reverse_proxy 127\.0\.0\.1:3970/);
  assert.doesNotMatch(r.stdout, /@audio|\/audio\/\*/);
  assert.doesNotMatch(r.stdout, /@device|:3003/);
});

test('--socket makes Caddy proxy to the Unix socket, with a default path', () => {
  const a = run(['--domain', 'patch.example.com', '--socket', '--print-caddyfile']);
  assert.equal(a.status, 0, a.stderr);
  assert.match(a.stdout, /reverse_proxy unix\/\/run\/patch\/server\.sock/);
  assert.doesNotMatch(a.stdout, /127\.0\.0\.1:3970/);
  const b = run(['--domain', 'patch.example.com', '--socket=/run/x/y.sock', '--print-caddyfile']);
  assert.match(b.stdout, /reverse_proxy unix\/\/run\/x\/y\.sock/);
});

test('with no domain it uses <ip>.sslip.io, a name that already resolves to the box', () => {
  const r = run(['--print-caddyfile'], { PATCH_INSTALL_PUBLIC_IP: '203.0.113.5' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^203-0-113-5\.sslip\.io \{$/m);
  // Whoever answers for that name decides where devices send their credentials.
  assert.match(r.stderr, /depends on sslip\.io.*--domain/);
  const own = run(['--domain', 'patch.example.com', '--print-caddyfile']);
  assert.doesNotMatch(own.stderr, /sslip/);
});

test('an IP that is not an IPv4 address is refused, not turned into a hostname', () => {
  const r = run(['--print-caddyfile'], { PATCH_INSTALL_PUBLIC_IP: '2001:db8::1' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /not an IPv4 address/);
});

// The installer refuses any OS but Linux before it looks at anything else, so the
// cases below that reach past that check can only run on Linux (CI, the box).
const NOT_LINUX = process.platform !== 'linux' && 'install-server.sh only runs on Linux';

test(
  'off Linux it says so, and installs nothing',
  { skip: process.platform === 'linux' && 'Linux runs the real installer' },
  () => {
    const r = run(['--user-mode', '--release-url', 'file:///nowhere']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /installs onto Linux/);
  },
);

test(
  'without root it says how to run it, and installs nothing',
  { skip: NOT_LINUX || process.getuid?.() === 0 },
  () => {
    const r = run(['--release-url', 'file:///nowhere']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /needs root/);
    assert.match(r.stderr, /--user-mode/);
  },
);

test(
  '--user-mode is for a normal user only',
  { skip: NOT_LINUX || process.getuid?.() !== 0 },
  () => {
    const r = run(['--user-mode']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /as root, leave it off/);
  },
);

test(
  'a tarball that is not the one the signed release names is not installed',
  { skip: NOT_LINUX },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'patch-install-'));
    const release = await fakeRelease(root);
    appendFileSync(join(release.assets, 'patch-server.tar.gz'), 'x');
    const r = install(root, release);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /patch-server\.tar\.gz is not the file the signed release names/);
    assert.ok(!existsSync(join(root, 'home/current')));
  },
);

test('a release.json changed after signing is refused', { skip: NOT_LINUX }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'patch-install-'));
  const release = await fakeRelease(root);
  const manifest = join(release.assets, 'release.json');
  writeFileSync(manifest, readFileSync(manifest, 'utf8').replace('"0.1.1"', '"9.9.9"'));
  const r = install(root, release);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /not signed by the Patch release key; nothing was installed/);
  assert.ok(!existsSync(join(root, 'home/current')));
});

test(
  'the shipped script does not trust a release signed by another key',
  { skip: NOT_LINUX },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'patch-install-'));
    const release = await fakeRelease(root);
    const r = install(root, { ...release, script: SCRIPT });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /not signed by the Patch release key; nothing was installed/);
    assert.ok(!existsSync(join(root, 'home/current')));
  },
);

/** A server on `version` in `home`, whose release carries the install script `release` is trusted by. */
function installed(home, version, release) {
  const dir = join(home, 'versions', version);
  mkdirSync(dir, { recursive: true });
  cpSync(release.script, join(dir, 'install-server.sh'));
  writeFileSync(join(dir, 'build-info.json'), JSON.stringify({ version }));
  symlinkSync(dir, join(home, 'current'));
}

test(
  'the recovery command in deploy.md refuses a tarball replaced together with its checksum, and installs the signed one',
  { skip: NOT_LINUX },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'patch-install-'));
    const release = await fakeRelease(root);
    const home = join(root, '.patch-server');
    installed(home, '0.1.0', release);
    const command = readFileSync(join(here, '..', 'deploy.md'), 'utf8')
      .split('<!-- recover:start -->')[1]
      .match(/^sh ~\S+ --user-mode/m)[0];
    const recover = () =>
      spawnSync('sh', ['-c', `${command} --no-service --release-url '${release.url}'`], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH, HOME: root },
      });
    const tarball = join(release.assets, 'patch-server.tar.gz');
    const signed = readFileSync(tarball);

    appendFileSync(tarball, 'x');
    writeFileSync(`${tarball}.sha256`, `${sha256(tarball)}  patch-server.tar.gz\n`);
    const refused = recover();
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /is not the file the signed release names/);
    assert.equal(readlinkSync(join(home, 'current')), join(home, 'versions/0.1.0'));

    writeFileSync(tarball, signed);
    const done = recover();
    assert.equal(done.status, 0, done.stderr);
    assert.match(readlinkSync(join(home, 'current')), /versions\/0\.1\.1$/);
    assert.ok(existsSync(join(home, 'current/install-server.sh')));
  },
);

test(
  'a signed release older than the installed one is not installed',
  { skip: NOT_LINUX },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'patch-install-'));
    const release = await fakeRelease(root, { release: '0.1.9' });
    installed(join(root, 'home'), '0.1.10', release);
    const r = install(root, release);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /0\.1\.9 is older than the installed 0\.1\.10; nothing was installed/);
  },
);

for (const [what, made, refusal] of [
  ['a development build', {}, /0\.1\.1, is not signed as stable; nothing was installed/],
  [
    'a release called stable that the stable key did not sign',
    { stable: true, stableKey: embeddedKey(SCRIPT) },
    /0\.1\.1, is not signed as stable; nothing was installed/,
  ],
  [
    'a stable release older than any the script installs',
    { stable: true },
    /0\.1\.1 is older than the oldest this script installs, \d+\.\d+\.\d+; nothing was installed/,
  ],
]) {
  test(
    `${what} published as the latest release is not installed`,
    { skip: NOT_LINUX },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'patch-install-'));
      const release = await fakeRelease(root, made);
      const script = readFileSync(release.script, 'utf8');
      writeFileSync(
        release.script,
        script.replace(/^DEFAULT_RELEASE_URL=.*$/m, `DEFAULT_RELEASE_URL="${release.url}"`),
      );
      const r = install(root, release);
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, refusal);
      assert.ok(!existsSync(join(root, 'home/current')));
    },
  );
}

test('without ssh-keygen nothing is fetched or installed', { skip: NOT_LINUX }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'patch-install-'));
  const release = await fakeRelease(root);
  const r = install(root, release, { PATH: pathOf(root, TOOLS_WITHOUT_SSH_KEYGEN) });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /ssh-keygen from OpenSSH 8\.1 or later is needed/);
  assert.ok(!existsSync(join(root, 'home')));
});

/** A PATH whose `node` is too old for the server, so the installer provisions its own. */
function pathWithOldNode(root) {
  mkdirSync(join(root, 'old'));
  writeFileSync(join(root, 'old/node'), '#!/bin/sh\necho false\n');
  chmodSync(join(root, 'old/node'), 0o755);
  return `${join(root, 'old')}:${process.env.PATH}`;
}

test(
  'a box without Node 22.14 gets the Node build the release pins',
  { skip: NOT_LINUX },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'patch-install-'));
    const r = install(root, await fakeRelease(root), { PATH: pathWithOldNode(root) });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Installing Node 22/);
    assert.ok(existsSync(join(root, 'home/node/bin/node')));
    assert.ok(existsSync(join(root, 'home/current/patch-server')));
  },
);

test(
  'a Node download that is not the pinned build is not installed',
  { skip: NOT_LINUX },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'patch-install-'));
    const release = await fakeRelease(root, { nodeSha256: '0'.repeat(64) });
    const r = install(root, release, { PATH: pathWithOldNode(root) });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /node\.tar\.gz is not the file the signed release names/);
    assert.ok(!existsSync(join(root, 'home/node')));
    assert.ok(!existsSync(join(root, 'home/current')));
  },
);

test('an unsupported CPU is named, not guessed at', { skip: NOT_LINUX }, () => {
  const r = run(['--user-mode', '--release-url', 'file:///nowhere'], {
    PATCH_INSTALL_UNAME_M: 'riscv64',
  });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /no Node build for/);
});

test(
  '--user-mode --no-service lays the release out and says how to start it',
  { skip: NOT_LINUX },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'patch-install-'));
    const home = join(root, 'home');
    const r = install(root, await fakeRelease(root));
    assert.equal(r.status, 0, r.stderr);
    assert.ok(existsSync(join(home, 'current/patch-server')));
    const env = readFileSync(join(home, 'server.env'), 'utf8');
    assert.match(env, /^PATCH_PUBLIC_URL=http:\/\/.*:3970$/m);
    assert.match(env, /^HOST=0\.0\.0\.0$/m);
    assert.match(r.stdout, /Start it with/);
  },
);

test('the build publishes the tarball under a stable name, its checksum, and the installer', async () => {
  const root = mkdtempSync(join(tmpdir(), 'patch-channel-'));
  const out = join(root, 'out');
  mkdirSync(out);
  const tarball = join(out, 'patch-server-0.1.9.tar.gz');
  writeFileSync(tarball, 'tarball bytes');
  const made = writeInstallChannel({ root: join(here, '..'), out, tarball });
  const sum = createHash('sha256').update('tarball bytes').digest('hex');
  assert.equal(made.sum, sum);
  assert.equal(
    readFileSync(join(out, 'patch-server.tar.gz.sha256'), 'utf8'),
    `${sum}  patch-server.tar.gz\n`,
  );
  assert.equal(readFileSync(join(out, 'install.sh'), 'utf8'), readFileSync(SCRIPT, 'utf8'));
});
