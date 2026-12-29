// The project release key is written down in four places, and an install that
// disagrees with the others refuses every release. The host's one-command
// installer (packages/host/installer/curl-install.sh) is then run for real against
// a release signed by a throwaway key, served over loopback http as a server serves it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { arch, platform, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  TOOLS_WITHOUT_SSH_KEYGEN,
  embeddedKey,
  embeddedStableKey,
  pathOf,
  throwawaySigner,
  trusting,
} from './lib/release-fixture.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const HOST_INSTALLER = join(root, 'packages/host/installer/curl-install.sh');
const SERVER_INSTALLER = join(root, 'packages/server/release/install-server.sh');

test('both install scripts, the updaters and the signer pin one release key', () => {
  const published = readFileSync(join(root, 'release/patch-release.pub'), 'utf8')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .join(' ');
  const inTypeScript = /RELEASE_PUBLIC_KEY\s*=\s*['"`]([^'"`]+)['"`]/.exec(
    readFileSync(join(root, 'packages/auth/src/release.ts'), 'utf8').replace(/\n\s*/g, ' '),
  );
  assert.match(published, /^ssh-ed25519 \S+$/);
  assert.equal(embeddedKey(HOST_INSTALLER), published);
  assert.equal(embeddedKey(SERVER_INSTALLER), published);
  assert.equal(inTypeScript?.[1].split(/\s+/).slice(0, 2).join(' '), published);
});

test('the server and its install script pin one stable key, and it is the published one', () => {
  const file = join(root, 'release/patch-stable.pub');
  const published = existsSync(file)
    ? readFileSync(file, 'utf8').split(/\s+/).slice(0, 2).join(' ')
    : '';
  const inTypeScript = /STABLE_PUBLIC_KEY: string \| null = (?:null|'([^']+)');/.exec(
    readFileSync(join(root, 'packages/auth/src/release.ts'), 'utf8').replace(/=\s+/g, '= '),
  );
  assert.ok(inTypeScript);
  const pinned = embeddedStableKey(SERVER_INSTALLER);
  assert.equal(inTypeScript[1] ?? '', pinned);
  // Published first, so that releases are signed with it before anything asks for it.
  if (pinned !== '') assert.equal(pinned, published);
});

const TARGET = `${platform()}-${arch()}`;
const TARBALL = `patch-host-${TARGET}.tar.gz`;

/** A signed release holding a host build whose installer only says it ran. */
async function fakeRelease() {
  const dir = mkdtempSync(join(tmpdir(), 'patch-release-key-'));
  const signer = throwawaySigner(dir);
  const assets = join(dir, 'assets');
  const unpacked = join(dir, 'build', `patch-host-${TARGET}`);
  mkdirSync(assets);
  mkdirSync(unpacked, { recursive: true });
  writeFileSync(
    join(unpacked, 'install'),
    '#!/bin/sh\necho "the host installer ran: $*; code $PATCH_JOIN_CODE"\n',
  );
  chmodSync(join(unpacked, 'install'), 0o755);
  const tarball = join(assets, TARBALL);
  assert.equal(
    spawnSync('tar', ['-czf', tarball, '-C', join(dir, 'build'), `patch-host-${TARGET}`]).status,
    0,
  );
  const sha256 = createHash('sha256').update(readFileSync(tarball)).digest('hex');
  writeFileSync(
    join(assets, `host-latest-${TARGET}.json`),
    JSON.stringify({ version: '0.1.1', artifacts: [{ target: TARGET, file: TARBALL, sha256 }] }),
  );
  await signer.sign(assets);
  // The server gives out the signed manifest under /api/host and the build under /api/daemon.
  mkdirSync(join(dir, 'api'));
  symlinkSync(assets, join(dir, 'api', 'host'));
  symlinkSync(assets, join(dir, 'api', 'daemon'));
  return { dir, assets, script: trusting(HOST_INSTALLER, dir, signer.publicKey) };
}

/** Run the installer against `release.dir` served on a loopback port, as a server would serve it. */
async function install(
  release,
  { script = release.script, path = process.env.PATH, args = [] } = {},
) {
  const server = createServer((req, res) => {
    const file = join(release.dir, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!file.startsWith(release.dir) || !existsSync(file)) return void res.writeHead(404).end();
    res.writeHead(200).end(readFileSync(file));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const child = spawn(
      '/bin/sh',
      [script, '--server', `http://127.0.0.1:${server.address().port}`, ...args],
      { env: { PATH: path, HOME: release.dir, PATCH_JOIN_CODE: 'code' } },
    );
    const r = { stdout: '', stderr: '' };
    child.stdout.on('data', (d) => (r.stdout += d));
    child.stderr.on('data', (d) => (r.stderr += d));
    r.status = await new Promise((resolve) => child.on('close', resolve));
    return r;
  } finally {
    server.close();
  }
}

const SKIP =
  !['darwin', 'linux'].includes(platform()) && 'the host installer runs on macOS and Linux';

test('a release the trusted key signed is installed', { skip: SKIP }, async () => {
  const r = await install(await fakeRelease());
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /signature and digest verified/);
  // The code reaches the installer in its environment, never as an argument.
  assert.match(
    r.stdout,
    /the host installer ran: --server http:\/\/127\.0\.0\.1:\d+ .*; code code/,
  );
  assert.doesNotMatch(r.stdout, /--join/);
});

test(
  'a code given as an argument is refused before anything is fetched',
  { skip: SKIP },
  async () => {
    const r = await install(await fakeRelease(), { args: ['--join', 'code'] });
    assert.equal(r.status, 64);
    assert.match(r.stderr, /Copy a fresh command/);
    assert.doesNotMatch(r.stdout, /patch install: this host is/);
  },
);

test(
  'a release signed by any other key is refused: the shipped script does not trust the throwaway',
  { skip: SKIP },
  async () => {
    const r = await install(await fakeRelease(), { script: HOST_INSTALLER });
    assert.equal(r.status, 65);
    assert.match(r.stderr, /not signed by the Patch release key; nothing was installed/);
    assert.doesNotMatch(r.stdout, /the host installer ran/);
  },
);

test(
  'an older signed release under the tag a code names is refused; the one it names is installed',
  { skip: SKIP },
  async () => {
    const release = await fakeRelease();
    const bin = join(release.dir, 'bin');
    mkdirSync(bin);
    // GitHub's answer for a file of the release: `curl -fsSL <url> -o <file>`.
    writeFileSync(
      join(bin, 'curl'),
      `#!/bin/sh\nexec cp "${release.assets}/$(basename "$2")" "$4"\n`,
    );
    chmodSync(join(bin, 'curl'), 0o755);
    const joining = (tag) =>
      spawnSync('sh', [release.script], {
        encoding: 'utf8',
        env: {
          PATH: `${bin}:${process.env.PATH}`,
          PATCH_JOIN_CODE: `patch-pair://?nonce=N&relay=wss%3A%2F%2Fr.example&rel=${tag}`,
        },
      });

    const rolledBack = joining('dev-0.2.0');
    assert.equal(rolledBack.status, 65, rolledBack.stderr);
    assert.match(rolledBack.stderr, /dev-0\.2\.0 is signed as 0\.1\.1; nothing was installed/);
    assert.doesNotMatch(rolledBack.stdout, /the host installer ran/);

    for (const tag of ['dev-0.1.1', 'v0.1.1']) {
      const named = joining(tag);
      assert.equal(named.status, 0, named.stderr);
      assert.match(named.stdout, /the host installer ran/);
    }
  },
);

test('a release.json changed after signing is refused', { skip: SKIP }, async () => {
  const release = await fakeRelease();
  const manifest = join(release.assets, 'release.json');
  writeFileSync(manifest, readFileSync(manifest, 'utf8').replace('"0.1.1"', '"9.9.9"'));
  const r = await install(release);
  assert.equal(r.status, 65);
  assert.match(r.stderr, /not signed by the Patch release key; nothing was installed/);
  assert.doesNotMatch(r.stdout, /the host installer ran/);
});

test(
  'a tarball that is not the one the signed release names is refused',
  { skip: SKIP },
  async () => {
    const release = await fakeRelease();
    appendFileSync(join(release.assets, TARBALL), 'x');
    const r = await install(release);
    assert.equal(r.status, 65);
    assert.match(r.stderr, /is not the file the signed release names; nothing was installed/);
    assert.doesNotMatch(r.stdout, /the host installer ran/);
  },
);

test('without ssh-keygen nothing is fetched or installed', { skip: SKIP }, async () => {
  const release = await fakeRelease();
  const r = await install(release, { path: pathOf(release.dir, TOOLS_WITHOUT_SSH_KEYGEN) });
  assert.equal(r.status, 69);
  assert.match(r.stderr, /ssh-keygen from OpenSSH 8\.1 or later is needed/);
  assert.doesNotMatch(r.stdout, /the host installer ran/);
});

test(
  'an ssh-keygen too old to verify a signature is refused the same way',
  { skip: SKIP },
  async () => {
    const release = await fakeRelease();
    const old = join(release.dir, 'old');
    mkdirSync(old);
    writeFileSync(
      join(old, 'ssh-keygen'),
      '#!/bin/sh\necho "usage: ssh-keygen [-q] [-b bits] [-t dsa | ecdsa | ed25519 | rsa]" >&2\nexit 1\n',
    );
    chmodSync(join(old, 'ssh-keygen'), 0o755);
    const r = await install(release, { path: `${old}:${process.env.PATH}` });
    assert.equal(r.status, 69);
    assert.match(r.stderr, /ssh-keygen from OpenSSH 8\.1 or later is needed/);
    assert.doesNotMatch(r.stdout, /the host installer ran/);
  },
);
