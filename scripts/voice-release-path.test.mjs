// The release path of Patch Voice beyond its signing (sign-voice-release.test.mjs): what Patch's own
// release carries for installs from before it was separate (carry-voice.mjs), what makes a Voice
// release stable (promote-voice.mjs), and that a stable Patch release carries only a Voice that is.
// Everything is made by the real scripts, with keys made for the test, and read back by the verifier
// servers and phones use and by `ssh-keygen`.
//
// Run: node --test scripts/voice-release-path.test.mjs   (after `pnpm --filter @patch/auth build`)

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, createPrivateKey } from 'node:crypto';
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
  isStableRelease,
  verifyRelease,
  verifyVoiceRelease,
} from '../packages/auth/dist/release.js';
import { carryVoice, versionCode } from './carry-voice.mjs';
import { checkCarried } from './check-voice-carried.mjs';
import { throwawaySigner } from './lib/release-fixture.mjs';
import { handOver } from './lib/voice-fixture.mjs';
import { checkDevelopment, checkSigned, manifestToSign } from './promote-voice.mjs';
import { sshSign } from './sign-release.mjs';
import { signVoiceRelease } from './sign-voice-release.mjs';

const sha256 = (b) => createHash('sha256').update(b).digest('hex');
let root;
let repoRoot;
let signer;
let updateKeyPath;
before(() => {
  root = mkdtempSync(join(tmpdir(), 'patch-voice-path-'));
  signer = throwawaySigner(root);
  repoRoot = join(root, 'repo');
  const certs = join(repoRoot, 'apps', 'mobile', 'certs');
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

const read = (dir, name) => readFileSync(join(dir, name));

/** A development release of Patch Voice `version`, as `sign-voice.yml` publishes it. */
async function devRelease(version, over = {}) {
  const dir = handOver(mkdtempSync(join(root, 'voice-')), { version, ...over });
  await signVoiceRelease({
    dir,
    version,
    tag: `dev-${version}`,
    gitSha: 'abc1234',
    releaseKeyPath: join(root, 'release.key'),
    updateKeyPath,
    repoRoot,
  });
  return dir;
}

/** The stable release of `dir`, made as promote-voice.yml makes it: the checked manifest, signed by both keys. */
function promote(dir, version) {
  const out = mkdtempSync(join(root, 'stable-'));
  cpSync(dir, out, { recursive: true });
  checkDevelopment({ dir: out, version, repoRoot });
  const body = manifestToSign({ dir: out, version, repoRoot });
  writeFileSync(join(out, 'voice-release.json'), body);
  writeFileSync(
    join(out, 'voice-release.json.sig'),
    ['release', 'stable']
      .map((k) => sshSign(Buffer.from(body), createPrivateKey(read(root, `${k}.key`))))
      .join(''),
  );
  checkSigned({ dir: out, version, repoRoot });
  return out;
}

/** A Patch release folder as its build leaves it, with what carry-apps.sh has already put in it. */
function patchBuild(version, carried) {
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
  if (carried) {
    writeFileSync(join(dir, `patch-voice-${carried.name}.apk`), carried.bytes);
    writeFileSync(
      join(dir, 'android-voice-latest.json'),
      JSON.stringify({
        version: carried.version,
        file: `patch-voice-${carried.name}.apk`,
        runtimeVersion: '0.3.38',
      }),
    );
  }
  return dir;
}
const carry = (dir, voiceDir, version) => carryVoice({ dir, voiceDir, version, repoRoot });
const signed = async (dir, version) => {
  await signer.sign(dir, { version });
  return verifyRelease(
    read(dir, 'release.json'),
    read(dir, 'release.json.sig').toString(),
    signer.publicKey,
  );
};

// --- the names ---------------------------------------------------------------------------------

test('Voice’s own APK and the copy Patch carries never share a name, even when the versions are equal', async () => {
  // Voice counts up from the Patch release it is pinned to, so 1.1.3000 can be both.
  const voice = await devRelease('1.1.3000');
  const patch = patchBuild('1.1.3000');
  const done = carry(patch, voice, '1.1.3000');
  assert.equal(done.file, 'patch-voice-1.1.3000.apk');
  assert.ok(readdirSync(voice).includes('patch-voice-app-1.1.3000.apk'));
  assert.notEqual(done.file, 'patch-voice-app-1.1.3000.apk');
  // Different bytes under the equal version: each is held to its own signed digest.
  writeFileSync(join(voice, 'patch-voice-app-1.1.3000.apk'), 'VOICE-APK-1.1.3000');
  const manifest = await signed(patch, '1.1.3000');
  assert.equal(manifest.files['patch-voice-1.1.3000.apk'].sha256, sha256('VOICE-APK-1.1.3000'));
  assert.equal(manifest.files['patch-voice-app-1.1.3000.apk'], undefined);
  const own = verifyVoiceRelease(
    read(voice, 'voice-release.json'),
    read(voice, 'voice-release.json.sig').toString(),
    signer.publicKey,
  );
  assert.ok(own.files['patch-voice-app-1.1.3000.apk']);
  assert.equal(own.files['patch-voice-1.1.3000.apk'], undefined);
});

// --- what the carried copy says, and what Android does with it ---------------------------------

test('the carried sidecar tells the truth about the APK: Voice’s version, the name installs from before read, its runtime', async () => {
  const voice = await devRelease('1.1.3052');
  const patch = patchBuild('1.1.4000');
  carry(patch, voice, '1.1.4000');
  const legacy = JSON.parse(read(patch, 'android-voice-latest.json'));
  assert.deepEqual(Object.keys(legacy).sort(), ['file', 'runtimeVersion', 'version']);
  assert.equal(legacy.file, 'patch-voice-1.1.4000.apk');
  assert.equal(legacy.version, '1.1.3052');
  assert.equal(legacy.runtimeVersion, 'voice-0.3.39');
  const manifest = await signed(patch, '1.1.4000');
  assert.equal(
    manifest.files[legacy.file].sha256,
    sha256(read(voice, 'patch-voice-app-1.1.3052.apk')),
  );
});

test('an install from before Patch Voice was separate: offered the carried APK once, accepted by Android, and not offered it again', async () => {
  // Built from Patch 1.1.3000 (versionCode of its version), on runtime 0.3.38, as the last flavour build was.
  const installed = { version: '1.1.3000', runtime: '0.3.38' };
  const voice = await devRelease('1.1.3052'); // pinned to Patch 1.1.3051 or later, and so above it
  const patch = patchBuild('1.1.3060', {
    name: '1.1.3000',
    version: '1.1.3000',
    bytes: 'OLD-FLAVOUR-APK',
  });
  carry(patch, voice, '1.1.3060');
  const manifest = await signed(patch, '1.1.3060');
  const sidecar = JSON.parse(read(patch, 'android-voice-latest.json'));
  // What those installs do (apps/mobile/src/lib/updateCheck.ts, before the split): the file is named for the signed Patch
  // release's version, held to that release, and offered when that version is newer than the build and the runtime differs.
  const file = `patch-voice-${manifest.version}.apk`;
  assert.equal(file, sidecar.file);
  assert.equal(manifest.files[file].sha256, sha256(read(patch, file)));
  const offered =
    versionCode(manifest.version) > versionCode(installed.version) &&
    sidecar.runtimeVersion !== installed.runtime;
  assert.equal(offered, true);
  // Android installs it over the old copy only for a higher versionCode: the APK is Voice's, at Voice's version.
  assert.ok(versionCode(sidecar.version) > versionCode(installed.version));
  // Once installed, it is Patch Voice at that version on a voice- runtime, which reads Voice's own files, and is up to date.
  const now = { version: sidecar.version, runtime: sidecar.runtimeVersion };
  const own = JSON.parse(read(voice, 'voice-latest.json'));
  assert.equal(own.version, now.version);
  assert.equal(own.runtimeVersion, now.runtime);
  assert.ok(!(versionCode(own.version) > versionCode(now.version)));
});

test('refuses to carry a Voice whose versionCode is below the build already carried, and carries an equal or higher one', async () => {
  const old = { name: '1.1.3100', version: '1.1.3100', bytes: 'OLD' };
  await assert.rejects(
    async () => carry(patchBuild('1.1.3110', old), await devRelease('1.1.3052'), '1.1.3110'),
    /older than the 1.1.3100 this release already carries/,
  );
  // The same build again, and a later one.
  carry(patchBuild('1.1.3110', old), await devRelease('1.1.3100'), '1.1.3110');
  carry(patchBuild('1.1.3110', old), await devRelease('1.1.3101'), '1.1.3110');
  // Nothing carried yet: nothing to be lower than.
  carry(patchBuild('1.1.3110'), await devRelease('1.1.3052'), '1.1.3110');
});

test('carrying checks what it takes in: the key, the files, and a release of Patch Voice', async () => {
  const voice = await devRelease('1.1.3052');
  const forged = mkdtempSync(join(root, 'forged-'));
  cpSync(voice, forged, { recursive: true });
  writeFileSync(
    join(forged, 'voice-release.json.sig'),
    sshSign(read(forged, 'voice-release.json'), createPrivateKey(read(root, 'stable.key'))),
  );
  assert.throws(
    () => carry(patchBuild('1.1.3060'), forged, '1.1.3060'),
    /not signed by the release key/,
  );
  const swapped = mkdtempSync(join(root, 'swapped-'));
  cpSync(voice, swapped, { recursive: true });
  writeFileSync(join(swapped, 'patch-voice-app-1.1.3052.apk'), 'SWAPPED');
  assert.throws(
    () => carry(patchBuild('1.1.3060'), swapped, '1.1.3060'),
    /not the file voice-release.json was signed over/,
  );
  const patchRelease = mkdtempSync(join(root, 'patchrel-'));
  writeFileSync(join(patchRelease, 'install.sh'), 'x');
  writeFileSync(join(patchRelease, 'patch-host-1.1.1-linux-x64.tar.gz'), 'HOST');
  writeFileSync(
    join(patchRelease, 'host-latest-linux-x64.json'),
    JSON.stringify({
      version: '1.1.1',
      gitSha: 'a',
      artifacts: [
        { target: 'linux-x64', file: 'patch-host-1.1.1-linux-x64.tar.gz', sha256: sha256('HOST') },
      ],
    }),
  );
  await signer.sign(patchRelease, { version: '1.1.1' });
  assert.throws(
    () => carry(patchBuild('1.1.3060'), patchRelease, '1.1.3060'),
    /ENOENT|voice-release/,
  );
});

// --- making it stable --------------------------------------------------------------------------

test('a stable Voice release is the development one promoted: both keys, the stable channel, the same files', async () => {
  const dev = await devRelease('1.1.3052');
  const stable = promote(dev, '1.1.3052');
  const manifest = verifyVoiceRelease(
    read(stable, 'voice-release.json'),
    read(stable, 'voice-release.json.sig').toString(),
    signer.publicKey,
  );
  assert.equal(manifest.channel, 'stable');
  assert.equal(
    isStableRelease(
      manifest,
      read(stable, 'voice-release.json'),
      read(stable, 'voice-release.json.sig').toString(),
      signer.stablePublicKey,
    ),
    true,
  );
  // Nothing but the channel changed, and every file is the one that was signed for development.
  const before = JSON.parse(read(dev, 'voice-release.json'));
  const { channel, ...rest } = manifest;
  assert.deepEqual(rest, before);
  for (const name of readdirSync(dev).filter(
    (n) => n !== 'voice-release.json' && n !== 'voice-release.json.sig',
  ))
    assert.equal(sha256(read(stable, name)), sha256(read(dev, name)));
});

test('what promoting refuses: a development release altered after signing, one already stable, one for another version', async () => {
  const dev = await devRelease('1.1.3052');
  const altered = mkdtempSync(join(root, 'altered-'));
  cpSync(dev, altered, { recursive: true });
  writeFileSync(join(altered, 'patch-voice-app-1.1.3052.apk'), 'ALTERED');
  assert.throws(
    () => checkDevelopment({ dir: altered, version: '1.1.3052', repoRoot }),
    /not the file voice-release.json was signed over/,
  );
  assert.throws(
    () => checkDevelopment({ dir: dev, version: '1.1.3053', repoRoot }),
    /is for 1.1.3052, not 1.1.3053/,
  );
  const stable = promote(dev, '1.1.3052');
  assert.throws(
    () => checkDevelopment({ dir: stable, version: '1.1.3052', repoRoot }),
    /already stable|stable key/,
  );
  // Signed by the release key alone, it is not stable however it is labelled.
  const half = mkdtempSync(join(root, 'half-'));
  cpSync(stable, half, { recursive: true });
  writeFileSync(
    join(half, 'voice-release.json.sig'),
    sshSign(read(half, 'voice-release.json'), createPrivateKey(read(root, 'release.key'))),
  );
  assert.throws(
    () => checkSigned({ dir: half, version: '1.1.3052', repoRoot }),
    /no signature of the stable key/,
  );
});

// --- a stable Patch release carries only a Voice that is stable --------------------------------

test('a Patch release to be made stable carries a Voice only if it is the stable one, or what the last stable release carried', async () => {
  const dev = await devRelease('1.1.3052');
  const newer = await devRelease('1.1.3053');
  const stable = promote(dev, '1.1.3052');
  const lastStable = patchBuild('1.1.3000', {
    name: '1.1.3000',
    version: '1.1.3000',
    bytes: 'OLD-FLAVOUR-APK',
  });
  await signed(lastStable, '1.1.3000');

  // Carrying the stable one: passes.
  const carriesStable = patchBuild('1.1.3060');
  carry(carriesStable, stable, '1.1.3060');
  await signed(carriesStable, '1.1.3060');
  assert.equal(
    checkCarried({ dir: carriesStable, voiceDir: stable, lastDir: lastStable, repoRoot }).carried,
    'patch-voice-1.1.3060.apk',
  );

  // Carrying a development build nobody promoted: refused, with a stable Voice and a last stable release to compare with.
  const carriesDev = patchBuild('1.1.3061');
  carry(carriesDev, newer, '1.1.3061');
  await signed(carriesDev, '1.1.3061');
  assert.throws(
    () => checkCarried({ dir: carriesDev, voiceDir: stable, lastDir: lastStable, repoRoot }),
    /promote that Patch Voice first/,
  );
  // ... and with no stable Voice yet at all.
  assert.throws(
    () => checkCarried({ dir: carriesDev, lastDir: lastStable, repoRoot }),
    /promote that Patch Voice first/,
  );

  // Carrying what the last stable release carried (no Voice release since): nothing about Voice changes.
  const unchanged = patchBuild('1.1.3062', {
    name: '1.1.3000',
    version: '1.1.3000',
    bytes: 'OLD-FLAVOUR-APK',
  });
  await signed(unchanged, '1.1.3062');
  assert.ok(checkCarried({ dir: unchanged, lastDir: lastStable, repoRoot }).carried);

  // Carrying none.
  const none = patchBuild('1.1.3063');
  await signed(none, '1.1.3063');
  assert.equal(checkCarried({ dir: none, repoRoot }).carried, null);
});

test('a development Voice release offered as the stable one is not taken for it', async () => {
  const dev = await devRelease('1.1.3052');
  const carriesDev = patchBuild('1.1.3061');
  carry(carriesDev, dev, '1.1.3061');
  await signed(carriesDev, '1.1.3061');
  assert.throws(
    () => checkCarried({ dir: carriesDev, voiceDir: dev, repoRoot }),
    /is not signed as stable/,
  );
});
