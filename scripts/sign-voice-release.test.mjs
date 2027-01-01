// What the Patch-side Voice signing job writes (scripts/sign-voice-release.mjs): a release of
// Patch Voice the verifier accepts as Voice's and as nothing else, and that refuses anything handed
// over that is not exactly a Voice release.
//
// Run: node --test scripts/sign-voice-release.test.mjs   (after `pnpm --filter @patch/auth build`)

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { X509Certificate, createHash, generateKeyPairSync, verify } from 'node:crypto';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  checkReleaseFile,
  verifyRelease,
  verifyVoiceRelease,
} from '../packages/auth/dist/release.js';
import { throwawaySigner } from './lib/release-fixture.mjs';
import { carryVoice } from './carry-voice.mjs';
import { signVoiceRelease } from './sign-voice-release.mjs';

const VERSION = '0.3.1234';
const TAG = `dev-${VERSION}`;
const sha256 = (b) => createHash('sha256').update(b).digest('hex');

let root;
let signer;
let updateKeyPath;
before(() => {
  root = mkdtempSync(join(tmpdir(), 'patch-sign-voice-'));
  signer = throwawaySigner(root);
  const certs = join(root, 'repo', 'apps', 'mobile', 'certs');
  mkdirSync(certs, { recursive: true });
  updateKeyPath = join(root, 'update.key');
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
      '/CN=test',
      '-keyout',
      updateKeyPath,
      '-out',
      join(certs, 'certificate.pem'),
    ],
    { stdio: 'ignore' },
  );
});
after(() => rmSync(root, { recursive: true, force: true }));

/** A Patch release folder as its build leaves it: one host build and a script. */
function patchBuild(version) {
  const dir = mkdtempSync(join(root, 'patch-'));
  writeFileSync(join(dir, 'install.sh'), '#!/bin/sh\n');
  const file = `patch-host-${version}-linux-x64.tar.gz`;
  writeFileSync(join(dir, file), 'HOST');
  writeFileSync(
    join(dir, 'host-latest-linux-x64.json'),
    JSON.stringify({
      version,
      gitSha: 'abc1234',
      artifacts: [{ target: 'linux-x64', file, sha256: sha256('HOST') }],
    }),
  );
  return dir;
}

const bundle = (runtime) =>
  JSON.stringify({ id: 'AB12', runtimeVersion: runtime, launchAsset: {} });

/** What Patch Voice's workflow hands over: an APK, its sidecar and an unsigned bundle. */
function handedOver(over = {}) {
  const dir = mkdtempSync(join(root, 'in-'));
  const runtime = over.runtime ?? 'voice-0.3.39';
  writeFileSync(join(dir, `patch-voice-${VERSION}.apk`), 'APK-BYTES');
  writeFileSync(
    join(dir, 'voice-latest.json'),
    JSON.stringify({
      version: VERSION,
      file: `patch-voice-${VERSION}.apk`,
      runtimeVersion: runtime,
      repo: 'patch-hq/patch-voice',
      tag: TAG,
      ...over.sidecar,
    }),
  );
  writeFileSync(
    join(dir, 'voice-mobile-update.json'),
    JSON.stringify({
      platform: 'android',
      runtimeVersion: runtime,
      version: VERSION,
      gitSha: 'abc1234',
      builtAt: '2027-01-01T00:00:00Z',
      manifest: bundle(runtime),
      ...over.update,
    }),
  );
  return dir;
}
const sign = (dir, over = {}) =>
  signVoiceRelease({
    dir,
    version: VERSION,
    gitSha: 'abc1234',
    tag: TAG,
    releaseKeyPath: join(root, 'release.key'),
    updateKeyPath,
    repoRoot: join(root, 'repo'),
    ...over,
  });
const read = (dir, name) => readFileSync(join(dir, name));

test('a signed Voice release verifies as Voice’s, holds each file to its digest, and signs the bundle', async () => {
  const dir = handedOver();
  await sign(dir);
  const manifest = verifyVoiceRelease(
    read(dir, 'voice-release.json'),
    read(dir, 'voice-release.json.sig').toString(),
    signer.publicKey,
  );
  assert.equal(manifest.version, VERSION);
  assert.equal(manifest.app, 'patch-voice');
  assert.deepEqual(Object.keys(manifest.files).sort(), [
    `patch-voice-${VERSION}.apk`,
    'voice-latest.json',
    'voice-mobile-update.json',
  ]);
  for (const name of Object.keys(manifest.files))
    checkReleaseFile(manifest, name, sha256(read(dir, name)));
  assert.throws(
    () => checkReleaseFile(manifest, `patch-voice-${VERSION}.apk`, sha256('other')),
    /does not match/,
  );
  const update = JSON.parse(read(dir, 'voice-mobile-update.json'));
  const cert = new X509Certificate(
    readFileSync(join(root, 'repo', 'apps', 'mobile', 'certs', 'certificate.pem')),
  );
  const sig = /sig="([^"]+)"/.exec(update.signature)[1];
  assert.ok(
    verify('sha256', Buffer.from(update.manifest), cert.publicKey, Buffer.from(sig, 'base64')),
  );
});

test('a release carries the bundle’s own files, each held to its digest', async () => {
  const dir = handedOver();
  const name = `mobile-update-${'a'.repeat(32)}.bundle`;
  writeFileSync(join(dir, name), 'JS');
  await sign(dir);
  const manifest = verifyVoiceRelease(
    read(dir, 'voice-release.json'),
    read(dir, 'voice-release.json.sig').toString(),
    signer.publicKey,
  );
  checkReleaseFile(manifest, name, sha256('JS'));
});

test('Patch’s verifier refuses a Voice release, so one can never be taken for the other', async () => {
  const dir = handedOver();
  await sign(dir);
  assert.throws(
    () =>
      verifyRelease(
        read(dir, 'voice-release.json'),
        read(dir, 'voice-release.json.sig').toString(),
        signer.publicKey,
      ),
    /release of patch-voice, not of Patch/,
  );
});

for (const [why, make, pattern] of [
  [
    'another file in the folder',
    () => {
      const d = handedOver();
      writeFileSync(join(d, 'run.sh'), 'x');
      return d;
    },
    /holds/,
  ],
  [
    'a bundle file not named by its content',
    () => {
      const d = handedOver();
      writeFileSync(join(d, 'mobile-update-x.bundle'), 'x');
      return d;
    },
    /holds/,
  ],
  [
    'a folder in it',
    () => {
      const d = handedOver();
      mkdirSync(join(d, 'sub'));
      return d;
    },
    /not a file/,
  ],
  [
    'an APK for another version',
    () => handedOver({ sidecar: { file: 'patch-voice-9.9.9.apk' } }),
    /voice-latest.json file/,
  ],
  [
    'a sidecar naming another repository',
    () => handedOver({ sidecar: { repo: 'someone/else' } }),
    /repo/,
  ],
  ['a sidecar for another tag', () => handedOver({ sidecar: { tag: 'dev-0.3.1' } }), /tag/],
  [
    'a runtime that is Patch’s',
    () => handedOver({ runtime: '0.3.39' }),
    /does not start with voice-/,
  ],
  [
    'a bundle for another runtime',
    () => handedOver({ update: { runtimeVersion: 'voice-9' } }),
    /runtime/,
  ],
  [
    'a bundle whose manifest is for another runtime',
    () => handedOver({ update: { manifest: bundle('0.3.39') } }),
    /bundle manifest runtime/,
  ],
  [
    'a bundle that arrived signed',
    () => handedOver({ update: { signature: 'sig="x", keyid="main"' } }),
    /arrived signed/,
  ],
]) {
  test(`refuses ${why}, and writes nothing`, async () => {
    const dir = make();
    await assert.rejects(() => sign(dir), pattern);
    assert.ok(!readdirSync(dir).includes('voice-release.json'));
  });
}

test('refuses a tag that is not the version’s', async () => {
  await assert.rejects(() => sign(handedOver(), { tag: 'dev-0.3.1' }), /not the tag/);
});

test('carries the APK into a Patch release before it is signed, under the names installs from before Voice was separate read', async () => {
  const voice = handedOver();
  await sign(voice);
  const patch = patchBuild('1.1.2000');
  const done = carryVoice({
    dir: patch,
    voiceDir: voice,
    version: '1.1.2000',
    repoRoot: join(root, 'repo'),
  });
  assert.equal(done.file, 'patch-voice-1.1.2000.apk');
  await signer.sign(patch, { version: '1.1.2000' });
  const manifest = verifyRelease(
    read(patch, 'release.json'),
    read(patch, 'release.json.sig').toString(),
    signer.publicKey,
  );
  assert.equal(manifest.app, undefined);
  for (const name of ['install.sh', 'patch-voice-1.1.2000.apk', 'android-voice-latest.json'])
    checkReleaseFile(manifest, name, sha256(read(patch, name)));
  const legacy = JSON.parse(read(patch, 'android-voice-latest.json'));
  assert.equal(legacy.file, 'patch-voice-1.1.2000.apk');
  assert.equal(legacy.version, '1.1.2000');
  assert.equal(legacy.runtimeVersion, 'voice-0.3.39');
  assert.equal(read(patch, 'patch-voice-1.1.2000.apk').toString(), 'APK-BYTES');
});

test('refuses to carry a Voice release the release key did not sign', async () => {
  const voice = handedOver();
  await sign(voice);
  const forged = mkdtempSync(join(root, 'forged-'));
  cpSync(voice, forged, { recursive: true });
  const other = generateKeyPairSync('ed25519');
  const { sshSign } = await import('./sign-release.mjs');
  writeFileSync(
    join(forged, 'voice-release.json.sig'),
    sshSign(read(forged, 'voice-release.json'), other.privateKey),
  );
  assert.throws(
    () =>
      carryVoice({
        dir: patchBuild('1.1.2001'),
        voiceDir: forged,
        version: '1.1.2001',
        repoRoot: join(root, 'repo'),
      }),
    /not signed by the release key/,
  );
});

test('refuses to carry an APK that is not the one signed', async () => {
  const voice = handedOver();
  await sign(voice);
  writeFileSync(join(voice, `patch-voice-${VERSION}.apk`), 'SWAPPED');
  assert.throws(
    () =>
      carryVoice({
        dir: patchBuild('1.1.2002'),
        voiceDir: voice,
        version: '1.1.2002',
        repoRoot: join(root, 'repo'),
      }),
    /not the file the Voice release was signed over/,
  );
});
