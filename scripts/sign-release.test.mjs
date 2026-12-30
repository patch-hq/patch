// What CI's sign job writes (scripts/sign-release.mjs), checked three ways: by the
// verifier every updater runs, by `ssh-keygen -Y verify` as the install scripts run it,
// and by the check a host from before release.json makes on its own tarball.
//
// Run: node --test scripts/sign-release.test.mjs   (after `pnpm --filter @patch/auth build`)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  X509Certificate,
  createHash,
  createPublicKey,
  generateKeyPairSync,
  verify,
} from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkReleaseFile, isStableRelease, verifyRelease } from '../packages/auth/dist/release.js';
import { promote, throwawaySigner } from './lib/release-fixture.mjs';
import { stableManifest } from './promote.mjs';
import { replaceApps, signRelease } from './sign-release.mjs';

const VERSION = '1.1.42';
const CHECK = fileURLToPath(new URL('check-release.sh', import.meta.url));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const rawPublic = (publicKey) => publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
const sshString = (b) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(Buffer.from(b).length);
  return Buffer.concat([len, Buffer.from(b)]);
};

/** A throwaway key pair in the forms the two secrets and their public halves take. */
function keys() {
  const release = generateKeyPairSync('ed25519');
  const artifact = generateKeyPairSync('ed25519');
  const blob = Buffer.concat([sshString('ssh-ed25519'), sshString(rawPublic(release.publicKey))]);
  return {
    releasePem: release.privateKey.export({ format: 'pem', type: 'pkcs8' }),
    releasePublic: `ssh-ed25519 ${blob.toString('base64')}`,
    artifactSeed: artifact.privateKey
      .export({ format: 'der', type: 'pkcs8' })
      .subarray(-32)
      .toString('base64url'),
    artifactPublic: rawPublic(artifact.publicKey).toString('base64url'),
  };
}

/** A built release as the sign job finds it, and the arguments to sign it with. */
function built() {
  const root = mkdtempSync(join(tmpdir(), 'patch-sign-release-'));
  const dir = join(root, 'assets');
  const k = keys();
  mkdirSync(dir);
  mkdirSync(join(root, 'release'));
  writeFileSync(join(root, 'release', 'patch-release.pub'), `${k.releasePublic} patch-release\n`);
  writeFileSync(
    join(root, 'release', 'third-party.json'),
    JSON.stringify({ node: { url: 'https://example.test/node.tar.gz', sha256: 'ab'.repeat(32) } }),
  );
  writeFileSync(join(root, 'release.key'), k.releasePem);
  writeFileSync(join(root, 'artifact.key'), `${k.artifactSeed}\n`);

  const host = `patch-host-${VERSION}-linux-x64.tar.gz`;
  const voice = `patch-voice-${VERSION}-linux-x64.tar.gz`;
  writeFileSync(join(dir, host), 'the host');
  writeFileSync(join(dir, voice), 'the voice component');
  writeFileSync(join(dir, 'install.sh'), '#!/bin/sh\n');
  const manifest = {
    version: VERSION,
    gitSha: 'abc1234',
    builtAt: '2026-01-01T00:00:00.000Z',
    artifacts: [
      {
        target: 'linux-x64',
        file: host,
        bytes: 8,
        sha256: sha256('the host'),
        voice: { file: voice, bytes: 19, sha256: sha256('the voice component') },
      },
    ],
  };
  const manifestPath = join(dir, 'host-latest-linux-x64.json');
  writeFileSync(manifestPath, JSON.stringify(manifest));
  return {
    root,
    dir,
    host,
    voice,
    manifest,
    manifestPath,
    keys: k,
    args: {
      dir,
      version: VERSION,
      gitSha: 'abc1234def',
      releaseKeyPath: join(root, 'release.key'),
      artifactKeyPath: join(root, 'artifact.key'),
      repoRoot: root,
      artifactPublicKey: k.artifactPublic,
    },
  };
}

const read = (r, name) => readFileSync(join(r.dir, name));

test('the signed manifest names every file and verifies as an updater verifies it', async () => {
  const r = built();
  await signRelease(r.args);

  const manifest = verifyRelease(
    read(r, 'release.json'),
    read(r, 'release.json.sig').toString(),
    r.keys.releasePublic,
  );
  assert.equal(manifest.version, VERSION);
  assert.equal(manifest.gitSha, 'abc1234def');
  assert.deepEqual(manifest.hosts, [{ target: 'linux-x64', file: r.host, voice: r.voice }]);
  assert.deepEqual(Object.keys(manifest.thirdParty), ['node']);
  assert.deepEqual(Object.keys(manifest.files), [
    'host-latest-linux-x64.json',
    'install.sh',
    r.host,
    `${r.host}.sig`,
    r.voice,
    `${r.voice}.sig`,
  ]);
  // Every digest is of the file as published, the host manifest included (it is rewritten by signing).
  for (const name of Object.keys(manifest.files)) {
    checkReleaseFile(manifest, name, sha256(read(r, name)));
    assert.equal(manifest.files[name].bytes, read(r, name).length);
  }
});

test('one file to a line, so a shell reads a digest without a JSON parser', async () => {
  const r = built();
  await signRelease(r.args);
  const line = read(r, 'release.json')
    .toString()
    .split('\n')
    .find((l) => l.startsWith('    "install.sh": {'));
  assert.match(line, new RegExp(`"sha256":"${sha256('#!/bin/sh\n')}"}`));
});

test('ssh-keygen accepts the signature against the public key file', async () => {
  const r = built();
  await signRelease(r.args);
  const allowed = join(r.root, 'allowed_signers');
  writeFileSync(allowed, `patch-release ${r.keys.releasePublic}\n`);
  const verifyWith = (input) =>
    execFileSync(
      'ssh-keygen',
      [
        '-Y',
        'verify',
        '-f',
        allowed,
        '-I',
        'patch-release',
        '-n',
        'patch-release',
        '-s',
        join(r.dir, 'release.json.sig'),
      ],
      { input, stdio: ['pipe', 'pipe', 'pipe'] },
    );
  verifyWith(read(r, 'release.json'));
  assert.throws(() => verifyWith(Buffer.concat([read(r, 'release.json'), Buffer.from(' ')])));
});

test('a host from before release.json accepts its tarball and the voice component', async () => {
  const r = built();
  await signRelease(r.args);
  const manifest = JSON.parse(read(r, 'host-latest-linux-x64.json'));
  assert.equal(manifest.signingPublicKey, r.keys.artifactPublic);
  // That host's check: Ed25519 over the raw 32-byte sha256, against the key the manifest carries.
  const key = createPublicKey({
    key: Buffer.concat([
      Buffer.from('302a300506032b6570032100', 'hex'),
      Buffer.from(manifest.signingPublicKey, 'base64url'),
    ]),
    format: 'der',
    type: 'spki',
  });
  const [artifact] = manifest.artifacts;
  for (const entry of [artifact, artifact.voice]) {
    const digest = createHash('sha256').update(read(r, entry.file)).digest();
    assert.equal(entry.sha256, digest.toString('hex'));
    assert.equal(verify(null, digest, key, Buffer.from(entry.sig, 'base64url')), true);
    assert.equal(read(r, `${entry.file}.sig`).toString(), `${entry.sig}\n`);
  }
});

/** Signing refuses, and leaves no release.json behind for a later step to publish. */
async function refuses(r, args, why) {
  await assert.rejects(signRelease(args), why);
  assert.throws(() => read(r, 'release.json'), /ENOENT/);
  assert.throws(() => read(r, 'release.json.sig'), /ENOENT/);
}

test('the phone update is signed with the key the app’s certificate names, or not at all', async () => {
  const r = built();
  const update = join(r.dir, 'mobile-update.json');
  writeFileSync(update, JSON.stringify({ manifest: '{"id":"x"}' }));

  // A certificate and its key, made for the test: the committed one's key is not here.
  const certs = join(r.args.repoRoot, 'apps', 'mobile', 'certs');
  mkdirSync(certs, { recursive: true });
  const key = join(certs, 'key.pem');
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=t',
      '-keyout',
      key,
      '-out',
      join(certs, 'certificate.pem'),
    ],
    { stdio: 'ignore' },
  );
  await refuses(r, { ...r.args, updateKeyPath: undefined }, /PATCH_UPDATE_SIGNING_KEY is not set/);
  const other = join(certs, 'other.pem');
  writeFileSync(
    other,
    generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
      type: 'pkcs8',
      format: 'pem',
    }),
  );
  await refuses(r, { ...r.args, updateKeyPath: other }, /does not match apps\/mobile\/certs/);

  await signRelease({ ...r.args, updateKeyPath: key });
  const signed = JSON.parse(readFileSync(update, 'utf8'));
  const sig = /^sig="([^"]+)", keyid="main"$/.exec(signed.signature)[1];
  const certificate = new X509Certificate(readFileSync(join(certs, 'certificate.pem'), 'utf8'));
  assert.ok(
    verify(
      'sha256',
      Buffer.from(signed.manifest),
      certificate.publicKey,
      Buffer.from(sig, 'base64'),
    ),
  );
});

test('nothing is signed without both keys', async () => {
  const r = built();
  await refuses(
    r,
    { ...r.args, releaseKeyPath: undefined },
    /PATCH_RELEASE_SIGNING_KEY is not set/,
  );
  await refuses(r, { ...r.args, releaseKeyPath: '' }, /PATCH_RELEASE_SIGNING_KEY is not set/);
  await refuses(
    r,
    { ...r.args, artifactKeyPath: undefined },
    /PATCH_ARTIFACT_SIGNING_KEY is not set/,
  );
  // The host manifest is still as built: no legacy signature was made on the way to refusing.
  assert.deepEqual(JSON.parse(read(r, 'host-latest-linux-x64.json')), r.manifest);
});

test('a release key that is not the committed public key is refused', async () => {
  const r = built();
  writeFileSync(r.args.releaseKeyPath, keys().releasePem);
  await refuses(r, r.args, /not the key in release\/patch-release\.pub/);
});

test('an artifact key that is not the one installed hosts know is refused', async () => {
  const r = built();
  await refuses(
    r,
    { ...r.args, artifactPublicKey: keys().artifactPublic },
    /not the key installed hosts know/,
  );
  // With no override, the key hosts know is the pinned one, which no throwaway key is.
  const { artifactPublicKey: _none, ...pinned } = r.args;
  await refuses(r, pinned, /not the key installed hosts know/);
});

test('a host manifest for another version is refused', async () => {
  const r = built();
  writeFileSync(r.manifestPath, JSON.stringify({ ...r.manifest, version: '1.1.41' }));
  await refuses(r, r.args, /is for 1\.1\.41, not 1\.1\.42/);
});

test('a host tarball that is not the one its manifest describes is refused', async () => {
  const r = built();
  writeFileSync(join(r.dir, r.host), 'another host');
  await refuses(r, r.args, /does not match the sha256/);

  const voice = built();
  writeFileSync(join(voice.dir, voice.voice), 'another voice component');
  await refuses(voice, voice.args, /does not match the sha256/);
});

test('a host manifest naming a file outside the release is refused', async () => {
  const r = built();
  const artifact = { ...r.manifest.artifacts[0], file: `../assets/${r.host}` };
  writeFileSync(r.manifestPath, JSON.stringify({ ...r.manifest, artifacts: [artifact] }));
  await refuses(r, r.args, /not a file in the release/);
});

test('a release with a folder in it, or with no host build, is refused', async () => {
  const r = built();
  mkdirSync(join(r.dir, 'mac-first-run'));
  await refuses(r, r.args, /mac-first-run is not a file/);

  const empty = built();
  rmSync(empty.manifestPath);
  await refuses(empty, empty.args, /no host manifest/);
});

test('a version that is not a release version is refused', async () => {
  const r = built();
  await refuses(r, { ...r.args, version: 'dev-1.1.42' }, /not a release version/);
  await refuses(r, { ...r.args, gitSha: '' }, /no commit given/);
});

test('a promoted release is called stable, and nothing else said of it changes', async () => {
  const r = built();
  await signRelease(r.args);
  const dev = read(r, 'release.json').toString();
  const stable = stableManifest(dev);
  assert.deepEqual(JSON.parse(stable), { ...JSON.parse(dev), channel: 'stable' });
  // The whole line, as check-release.sh and the server's install script look for it.
  assert.ok(stable.split('\n').includes('  "channel": "stable",'));
  assert.throws(() => stableManifest(stable), /not a development build/);
  assert.throws(() => stableManifest('{}'), /not a development build/);
});

test('only a release the stable key signed is stable', async () => {
  const r = built();
  await signRelease(r.args);
  const { root } = r;
  const signer = throwawaySigner(root);
  const repoRoot = join(root, 'repo');
  const files = () => [read(r, 'release.json'), read(r, 'release.json.sig').toString()];
  const isStable = () => {
    const [manifest, signature] = files();
    const release = verifyRelease(manifest, signature, signer.publicKey);
    assert.equal(release.channel, 'stable');
    return isStableRelease(release, manifest, signature, signer.stablePublicKey);
  };
  /** What check-release.sh says of the signatures; it stops later, at files this release lacks. */
  const checked = () => {
    const { stderr } = spawnSync('bash', [CHECK, r.dir, 'no-version'], {
      cwd: repoRoot,
      encoding: 'utf8',
    });
    return /not signed as version no-version/.test(stderr);
  };

  // What anyone with the release key alone can make: the line, without the stable signature.
  const dev = read(r, 'release.json');
  const releaseKeyPath = join(root, 'release.key');
  for (const keys of [[releaseKeyPath], [releaseKeyPath, releaseKeyPath]]) {
    promote(r.dir, ...keys);
    assert.equal(isStable(), false);
    assert.equal(checked(), false);
    writeFileSync(join(r.dir, 'release.json'), dev);
  }

  signer.promote(r.dir);
  assert.equal(isStable(), true);
  assert.equal(checked(), true);
  // The key a server asks for when it is given none is the project's, which did not sign this.
  const [manifest, signature] = files();
  const release = verifyRelease(manifest, signature, signer.publicKey);
  assert.equal(isStableRelease(release, manifest, signature), false);
  // An installed copy from before the stable key reads the first signature: the release key's.
  const [, first] = /^(-----BEGIN[\s\S]*?END SSH SIGNATURE-----\n)/.exec(files()[1]);
  assert.ok(verifyRelease(files()[0], first, signer.publicKey));
});

/** The apps of `version` in `dir`, for a release of VERSION, the Mac's complete for `release`. */
function apps(dir, version, release) {
  mkdirSync(dir, { recursive: true });
  const file = `Patch-${version}-arm64-mac.zip`;
  const dmg = `Patch-${version}-arm64.dmg`;
  writeFileSync(join(dir, file), `zip ${version}`);
  writeFileSync(join(dir, `${file}.blockmap`), 'map');
  writeFileSync(join(dir, dmg), `dmg ${version}`);
  writeFileSync(join(dir, 'latest-mac.yml'), `path: ${file}\n`);
  writeFileSync(join(dir, 'desktop-latest.json'), JSON.stringify({ version, file, dmg, release }));
  const linux = {
    version,
    file: `Patch-${version}-x86_64.AppImage`,
    deb: `Patch-${version}-amd64.deb`,
  };
  writeFileSync(join(dir, linux.file), `image ${version}`);
  writeFileSync(join(dir, linux.deb), `deb ${version}`);
  writeFileSync(join(dir, 'latest-linux.yml'), `path: ${linux.file}\n`);
  writeFileSync(join(dir, 'desktop-linux-latest.json'), JSON.stringify(linux));
  for (const [json, file] of [
    ['android-latest.json', `patch-${VERSION}.apk`],
    ['android-voice-latest.json', `patch-voice-${VERSION}.apk`],
    ['tv-latest.json', `patch-tv-${version}.apk`],
  ]) {
    writeFileSync(join(dir, file), `${json} ${version}`);
    writeFileSync(join(dir, json), JSON.stringify({ version, file }));
  }
}

test('apps that land later replace the carried ones, and nothing else said of the release changes', async () => {
  const r = built();
  apps(r.dir, '1.1.40', '1.1.40');
  await signRelease(r.args);
  const before = JSON.parse(read(r, 'release.json'));
  const appDir = join(r.root, 'app');
  apps(appDir, VERSION, VERSION);
  const args = { dir: r.dir, appDir, releaseKeyPath: r.args.releaseKeyPath, repoRoot: r.root };
  await replaceApps(args);

  const after = verifyRelease(
    read(r, 'release.json'),
    read(r, 'release.json.sig').toString(),
    r.keys.releasePublic,
  );
  const names = Object.keys(after.files);
  assert.deepEqual(names, names.toSorted());
  assert.deepEqual(
    readdirSync(r.dir).sort(),
    [...names, 'release.json', 'release.json.sig'].sort(),
  );
  assert.ok(names.includes(`Patch-${VERSION}-arm64-mac.zip.blockmap`));
  assert.ok(names.includes(`Patch-${VERSION}-x86_64.AppImage`));
  assert.ok(!names.some((n) => n.includes('1.1.40')));
  for (const name of names) checkReleaseFile(after, name, sha256(read(r, name)));
  const isApp = (n) => /^Patch-|^latest-|-latest\.json$|\.apk$/.test(n);
  const others = (m) => Object.entries(m.files).filter(([n]) => !isApp(n));
  assert.deepEqual(others(after), others(before));
  assert.deepEqual({ ...after, files: 0 }, { ...before, files: 0 });
});

test('an older Mac app never replaces a newer one', async () => {
  const r = built();
  apps(r.dir, '1.1.41', '1.1.41');
  await signRelease(r.args);
  const args = { dir: r.dir, releaseKeyPath: r.args.releaseKeyPath, repoRoot: r.root };
  const app = (version) => {
    const appDir = join(r.root, `app-${version}`);
    apps(appDir, version, version);
    return replaceApps({ ...args, appDir });
  };
  const signed = read(r, 'release.json').toString();
  await assert.rejects(app('1.1.9'), /already has a newer Mac app: 1\.1\.41, not 1\.1\.9/);
  assert.equal(read(r, 'release.json').toString(), signed);
  assert.equal((await app('1.1.41')).app, 'Patch-1.1.41-arm64-mac.zip');
  assert.equal((await app(VERSION)).app, `Patch-${VERSION}-arm64-mac.zip`);
});

test('apps are refused when not whole, of two versions, or with anything else beside them', async () => {
  const r = built();
  await signRelease(r.args);
  const appDir = join(r.root, 'app');
  apps(appDir, VERSION, VERSION);
  const args = { dir: r.dir, appDir, releaseKeyPath: r.args.releaseKeyPath, repoRoot: r.root };
  writeFileSync(join(appDir, 'install.sh'), 'x');
  await assert.rejects(replaceApps(args), /not part of an app: install.sh/);
  rmSync(join(appDir, 'install.sh'));
  rmSync(join(appDir, `Patch-${VERSION}-arm64.dmg`));
  await assert.rejects(replaceApps(args), /the apps have no Patch-1\.1\.42-arm64\.dmg/);
  apps(appDir, VERSION, VERSION);
  rmSync(join(appDir, `Patch-${VERSION}-x86_64.AppImage`));
  await assert.rejects(replaceApps(args), /the apps have no Patch-1\.1\.42-x86_64\.AppImage/);
  const linux = JSON.parse(readFileSync(join(appDir, 'desktop-linux-latest.json'), 'utf8'));
  writeFileSync(join(appDir, linux.file), 'image');
  writeFileSync(
    join(appDir, 'desktop-linux-latest.json'),
    JSON.stringify({ ...linux, version: '1.1.41' }),
  );
  await assert.rejects(
    replaceApps(args),
    /desktop-linux-latest\.json is for 1\.1\.41, and the Mac app is 1\.1\.42/,
  );
});

test('a release whose other files changed since it was signed is not signed again', async () => {
  const r = built();
  await signRelease(r.args);
  const appDir = join(r.root, 'app');
  apps(appDir, VERSION, VERSION);
  writeFileSync(join(r.dir, 'install.sh'), 'something else');
  await assert.rejects(
    replaceApps({ dir: r.dir, appDir, releaseKeyPath: r.args.releaseKeyPath, repoRoot: r.root }),
    /install\.sh is not the file the release was signed over/,
  );
});
