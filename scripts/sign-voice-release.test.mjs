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
import { handOver } from './lib/voice-fixture.mjs';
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
  return handOver(mkdtempSync(join(root, 'in-')), { version: VERSION, ...over });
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
  assert.deepEqual(
    Object.keys(manifest.files)
      .filter((n) => !n.startsWith('mobile-update-'))
      .sort(),
    [`patch-voice-app-${VERSION}.apk`, 'voice-latest.json', 'voice-mobile-update.json'],
  );
  for (const name of Object.keys(manifest.files))
    checkReleaseFile(manifest, name, sha256(read(dir, name)));
  assert.throws(
    () => checkReleaseFile(manifest, `patch-voice-app-${VERSION}.apk`, sha256('other')),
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
  const files = readdirSync(dir).filter((n) => n.startsWith('mobile-update-'));
  assert.equal(files.length, 2);
  await sign(dir);
  const manifest = verifyVoiceRelease(
    read(dir, 'voice-release.json'),
    read(dir, 'voice-release.json.sig').toString(),
    signer.publicKey,
  );
  for (const name of files) checkReleaseFile(manifest, name, sha256(read(dir, name)));
});

/** The bundle manifest of a folder, and the folder with it replaced. */
const withBundle = (change) => {
  const dir = handedOver();
  const update = JSON.parse(read(dir, 'voice-mobile-update.json'));
  const manifest = JSON.parse(update.manifest);
  change(manifest, dir);
  update.manifest = JSON.stringify(manifest);
  writeFileSync(join(dir, 'voice-mobile-update.json'), JSON.stringify(update));
  return dir;
};
const BASE = `https://github.com/patch-hq/patch-voice/releases/download/${TAG}/`;

for (const [why, make, pattern] of [
  [
    'a bundle file at another repository',
    () =>
      withBundle(
        (m) =>
          (m.launchAsset.url = m.launchAsset.url.replace('patch-hq/patch-voice', 'someone/else')),
      ),
    /not in https:\/\/github.com\/patch-hq\/patch-voice\/releases\/download\/dev-/,
  ],
  [
    'a bundle file from another release of this repository',
    () => withBundle((m) => (m.assets[0].url = m.assets[0].url.replace(TAG, 'dev-0.3.1'))),
    /not in /,
  ],
  [
    'a bundle file at another host',
    () => withBundle((m) => (m.assets[0].url = 'https://example.test/x.png')),
    /not in /,
  ],
  [
    'a bundle file that is not in the folder',
    () => withBundle((m) => (m.assets[0].url = `${BASE}mobile-update-${'b'.repeat(32)}.png`)),
    /which is not in the release/,
  ],
  [
    'a bundle file whose hash is not the manifest’s',
    () => withBundle((m) => (m.launchAsset.hash = 'AAAA')),
    /not the file the bundle manifest's hash says/,
  ],
  [
    'a bundle file not named by its content',
    () =>
      withBundle((m, dir) => {
        const name = m.assets[0].url.slice(BASE.length);
        m.assets[0].key = 'c'.repeat(32);
        assert.ok(readdirSync(dir).includes(name));
      }),
    /not named by the content/,
  ],
  [
    'a bundle file the manifest does not name',
    () =>
      withBundle((m, dir) => writeFileSync(join(dir, `mobile-update-${'d'.repeat(32)}.png`), 'x')),
    /does not name it/,
  ],
  [
    'a bundle with no launch asset',
    () => withBundle((m) => delete m.launchAsset),
    /no launchAsset/,
  ],
]) {
  test(`refuses ${why}, before signing anything`, async () => {
    const dir = make();
    await assert.rejects(() => sign(dir), pattern);
    assert.ok(!readdirSync(dir).includes('voice-release.json'));
    assert.equal(JSON.parse(read(dir, 'voice-mobile-update.json')).signature, undefined);
  });
}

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
    () => handedOver({ sidecar: { file: 'patch-voice-app-9.9.9.apk' } }),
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
