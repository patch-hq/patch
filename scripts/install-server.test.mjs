// The one-command server installer (packages/server/release/install-server.sh),
// run for real against a fake release tarball served from a file:// URL.
//
// What a laptop cannot do is issue a certificate or write /etc/systemd, so those
// halves are covered by what the script PRODUCES (the Caddyfile it would write,
// the refusals it makes) and by a real run of the rest in --user-mode.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const TEMPLATE = join(here, '..', 'packages/server/release');
const SCRIPT = join(TEMPLATE, 'install-server.sh');

function fakeTarball(root, { release = '0.1.1', corrupt = false } = {}) {
  const dir = join(root, 'build', `patch-server-${release}`);
  mkdirSync(join(dir, 'server/dist'), { recursive: true });
  mkdirSync(join(dir, 'web'), { recursive: true });
  for (const f of ['patch-server', 'install', 'server.env.example'])
    cpSync(join(TEMPLATE, f), join(dir, f));
  writeFileSync(join(dir, 'server/dist/index.js'), 'console.log("up")\n');
  // `patch-server key store`: a machine with a key store, unless the test says otherwise.
  mkdirSync(join(dir, 'server/dist/scripts'), { recursive: true });
  writeFileSync(
    join(dir, 'server/dist/scripts/key.js'),
    "if (process.env.FAKE_NO_KEY_STORE) { console.error('no key store here'); process.exit(Number(process.env.FAKE_NO_KEY_STORE)); } console.log('a key store');\n",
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
  const tarball = join(root, 'patch-server.tar.gz');
  const r = spawnSync('tar', [
    '-czf',
    tarball,
    '-C',
    join(root, 'build'),
    `patch-server-${release}`,
  ]);
  assert.equal(r.status, 0);
  const sum = createHash('sha256').update(readFileSync(tarball)).digest('hex');
  writeFileSync(`${tarball}.sha256`, `${corrupt ? '0'.repeat(64) : sum}  patch-server.tar.gz\n`);
  return `file://${tarball}`;
}

const run = (args, env = {}) =>
  spawnSync('sh', [SCRIPT, ...args], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: env.HOME ?? '/nonexistent', ...env },
  });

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

test('a download that does not match its checksum is not installed', { skip: NOT_LINUX }, () => {
  const root = mkdtempSync(join(tmpdir(), 'patch-install-'));
  const url = fakeTarball(root, { corrupt: true });
  const home = join(root, 'home');
  const r = run(['--user-mode', '--no-service', '--release-url', url, '--home', home], {
    HOME: root,
  });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /does not match its published checksum/);
  assert.ok(!existsSync(join(home, 'current')));
});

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
  () => {
    const root = mkdtempSync(join(tmpdir(), 'patch-install-'));
    const url = fakeTarball(root);
    const home = join(root, 'home');
    const r = run(['--user-mode', '--no-service', '--release-url', url, '--home', home], {
      HOME: root,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(existsSync(join(home, 'current/patch-server')));
    const env = readFileSync(join(home, 'server.env'), 'utf8');
    assert.match(env, /^PATCH_PUBLIC_URL=http:\/\/.*:3970$/m);
    assert.match(env, /^HOST=0\.0\.0\.0$/m);
    assert.match(r.stdout, /Start it with/);
  },
);

test('the build publishes the tarball under a stable name, its checksum, and the installer', async () => {
  const { writeInstallChannel } = await import('./build-server.mjs');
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
