#!/usr/bin/env node
// Signs a built release (spec/11 § Release verification). Run by the `sign` job of
// release.yml over the folder of files about to be published, by the `publish` job of
// mac-app.yml to put a Mac app into a release already signed, and by promote.yml to
// sign one as stable; by nothing else.
//
// It imports only Node's own modules: the job that holds the signing keys installs no
// dependencies and runs no other code from the repository.
//
//   node scripts/sign-release.mjs <assets-dir> --version 1.1.42 --git-sha abc1234
//   node scripts/sign-release.mjs <assets-dir> --mac-app <app-dir>
//   node scripts/sign-release.mjs <assets-dir> --stable
//                                 (these two need no key but the release and stable ones)
//
//   PATCH_RELEASE_SIGNING_KEY    path to the project release key (Ed25519, PKCS8 PEM)
//   PATCH_STABLE_SIGNING_KEY     path to the key that signs stable releases as well (the same
//                                form), once release/patch-stable.pub names one
//   PATCH_UPDATE_SIGNING_KEY     path to the phone's update key (RSA, PEM), whose certificate
//                                the app carries
//   PATCH_ARTIFACT_SIGNING_KEY   path to the key hosts from before release.json verify
//                                their artifact against (a base64url 32-byte seed)
//
// Writes release.json and release.json.sig, and for hosts that predate them the
// `sig`/`signingPublicKey` fields of each host-latest-<target>.json and a `.sig` beside
// each host tarball. Any signature that cannot be made stops the release.

import {
  X509Certificate,
  createHash,
  createPrivateKey,
  createPublicKey,
  sign,
  verify,
} from 'node:crypto';
import {
  copyFileSync,
  createReadStream,
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const NAMESPACE = 'patch-release';
const MANIFEST = 'release.json';
const SIGNATURE = 'release.json.sig';
/** What every host from before release.json has seen as `signingPublicKey`. */
const ARTIFACT_PUBLIC_KEY = 'OP20pg3ATDkyVQq9zm6AZDrO3IEmjA035ngt1L8X7QQ';

const sha256File = (path) =>
  new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(path)
      .on('data', (d) => hash.update(d))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')));
  });

const sshString = (b) => {
  const body = Buffer.from(b);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length);
  return Buffer.concat([len, body]);
};

const rawPublicKey = (privateKey) =>
  createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).subarray(-32);

const sshPublicKeyBlob = (privateKey) =>
  Buffer.concat([sshString('ssh-ed25519'), sshString(rawPublicKey(privateKey))]);

/** `message` signed as `ssh-keygen -Y sign -n patch-release` would sign it. */
export function sshSign(message, privateKey) {
  const signed = Buffer.concat([
    Buffer.from('SSHSIG'),
    sshString(NAMESPACE),
    sshString(''),
    sshString('sha512'),
    sshString(createHash('sha512').update(message).digest()),
  ]);
  const version = Buffer.alloc(4);
  version.writeUInt32BE(1);
  const blob = Buffer.concat([
    Buffer.from('SSHSIG'),
    version,
    sshString(sshPublicKeyBlob(privateKey)),
    sshString(NAMESPACE),
    sshString(''),
    sshString('sha512'),
    sshString(Buffer.concat([sshString('ssh-ed25519'), sshString(sign(null, signed, privateKey))])),
  ]);
  const lines = blob
    .toString('base64')
    .match(/.{1,70}/g)
    .join('\n');
  return `-----BEGIN SSH SIGNATURE-----\n${lines}\n-----END SSH SIGNATURE-----\n`;
}

/** The signing key in the file at `path`, which must be the private half of release/`pub`. */
function pinnedKey(name, path, pub, repoRoot) {
  const pem = path ? readFileSync(path, 'utf8').trim() : '';
  if (!pem) throw new Error(`${name} is not set: the release cannot be signed`);
  const key = createPrivateKey(pem);
  const pinned = readFileSync(join(repoRoot, 'release', pub), 'utf8');
  const mine = `ssh-ed25519 ${sshPublicKeyBlob(key).toString('base64')}`;
  if (mine !== pinned.trim().split(/\s+/).slice(0, 2).join(' ')) {
    throw new Error(
      `${name} is not the key in release/${pub}: every install would refuse a release signed with it`,
    );
  }
  return key;
}

const releaseKey = (path, repoRoot) =>
  pinnedKey('PATCH_RELEASE_SIGNING_KEY', path, 'patch-release.pub', repoRoot);

function artifactKey(path, expectedPublicKey) {
  if (!path)
    throw new Error(
      'PATCH_ARTIFACT_SIGNING_KEY is not set: hosts from before release.json could not update',
    );
  const seed = Buffer.from(readFileSync(path, 'utf8').trim(), 'base64url');
  if (seed.length !== 32)
    throw new Error(`the artifact signing key is ${seed.length} bytes, expected a 32-byte seed`);
  // PKCS8 prefix for an Ed25519 seed (RFC 8410): node:crypto has no raw-key import.
  const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]);
  const key = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
  if (rawPublicKey(key).toString('base64url') !== expectedPublicKey) {
    throw new Error(
      'PATCH_ARTIFACT_SIGNING_KEY is not the key installed hosts know: they would refuse this release',
    );
  }
  return key;
}

/**
 * Sign each host tarball the way hosts from before release.json check it: Ed25519 over the
 * raw sha256 digest, base64url, against a public key the manifest itself carries. Returns
 * what release.json says about hosts.
 */
async function signHostManifests(dir, key, version) {
  const publicKey = rawPublicKey(key).toString('base64url');
  const hosts = [];
  for (const name of readdirSync(dir)
    .filter((n) => /^host-latest-.+\.json$/.test(n))
    .sort()) {
    const manifest = JSON.parse(readFileSync(join(dir, name), 'utf8'));
    if (manifest.version !== version) {
      throw new Error(
        `${name} is for ${manifest.version}, not ${version}: refusing to mix two builds in one release`,
      );
    }
    const signTarball = async (entry) => {
      // The name comes from a build job; the signature is written beside it, in this folder only.
      if (basename(entry.file) !== entry.file)
        throw new Error(`${name} names ${entry.file}, which is not a file in the release`);
      const digest = await sha256File(join(dir, entry.file));
      if (digest !== entry.sha256)
        throw new Error(`${entry.file} does not match the sha256 ${name} gives for it`);
      entry.sig = sign(null, Buffer.from(digest, 'hex'), key).toString('base64url');
      writeFileSync(join(dir, `${entry.file}.sig`), `${entry.sig}\n`);
    };
    for (const artifact of manifest.artifacts) {
      await signTarball(artifact);
      if (artifact.voice) await signTarball(artifact.voice);
      hosts.push({
        target: artifact.target,
        file: artifact.file,
        ...(artifact.voice ? { voice: artifact.voice.file } : {}),
      });
    }
    manifest.signingPublicKey = publicKey;
    writeFileSync(join(dir, name), `${JSON.stringify(manifest, null, 2)}\n`);
  }
  if (hosts.length === 0) throw new Error('the release has no host manifest');
  return hosts;
}

/**
 * Sign the phone's over-the-air manifest, as `expo-updates` checks it: RSA-SHA256 over its
 * exact bytes, under the key id in the app's `codeSigningMetadata`.
 */
function signMobileUpdate(path, keyPath, certificate) {
  if (!keyPath)
    throw new Error('PATCH_UPDATE_SIGNING_KEY is not set: the phone update cannot be signed');
  const update = JSON.parse(readFileSync(path, 'utf8'));
  const body = Buffer.from(update.manifest);
  const signature = sign('sha256', body, createPrivateKey(readFileSync(keyPath, 'utf8')));
  if (!verify('sha256', body, new X509Certificate(certificate).publicKey, signature)) {
    throw new Error(
      'PATCH_UPDATE_SIGNING_KEY does not match apps/mobile/certs/certificate.pem: ' +
        'every installed app would refuse this update',
    );
  }
  update.signature = `sig="${signature.toString('base64')}", keyid="main"`;
  writeFileSync(path, `${JSON.stringify(update, null, 2)}\n`);
}

/** One entry to a line, so the install scripts can read a file's digest with awk. */
function render(manifest) {
  const block = (entries) =>
    entries.length === 0
      ? '{}'
      : `{\n${entries.map(([k, v]) => `    ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(',\n')}\n  }`;
  return (
    '{\n' +
    `  "version": ${JSON.stringify(manifest.version)},\n` +
    (manifest.channel ? `  "channel": ${JSON.stringify(manifest.channel)},\n` : '') +
    `  "gitSha": ${JSON.stringify(manifest.gitSha)},\n` +
    `  "builtAt": ${JSON.stringify(manifest.builtAt)},\n` +
    `  "files": ${block(Object.entries(manifest.files))},\n` +
    `  "hosts": [${manifest.hosts.map((h) => `\n    ${JSON.stringify(h)}`).join(',')}\n  ],\n` +
    `  "thirdParty": ${block(Object.entries(manifest.thirdParty))}\n` +
    '}\n'
  );
}

/** One signature per key, the release key's first: it is the one `ssh-keygen` reads. */
function writeManifest(dir, manifest, ...keys) {
  const body = render(manifest);
  JSON.parse(body);
  writeFileSync(join(dir, MANIFEST), body);
  writeFileSync(join(dir, SIGNATURE), keys.map((key) => sshSign(Buffer.from(body), key)).join(''));
}

export async function signRelease({
  dir,
  version,
  gitSha,
  releaseKeyPath,
  artifactKeyPath,
  updateKeyPath,
  builtAt,
  repoRoot = REPO_ROOT,
  artifactPublicKey = ARTIFACT_PUBLIC_KEY,
}) {
  if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) throw new Error(`not a release version: ${version}`);
  if (!gitSha) throw new Error('no commit given for the release');
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile()) throw new Error(`${entry.name} is not a file: a release is a flat folder`);
  }
  const key = releaseKey(releaseKeyPath, repoRoot);
  const thirdParty = JSON.parse(
    readFileSync(join(repoRoot, 'release', 'third-party.json'), 'utf8'),
  );
  const hosts = await signHostManifests(
    dir,
    artifactKey(artifactKeyPath, artifactPublicKey),
    version,
  );

  const update = join(dir, 'mobile-update.json');
  if (existsSync(update)) {
    const certificate = join(repoRoot, 'apps', 'mobile', 'certs', 'certificate.pem');
    signMobileUpdate(update, updateKeyPath, readFileSync(certificate, 'utf8'));
  }

  const files = {};
  for (const name of readdirSync(dir).sort()) {
    if (name === MANIFEST || name === SIGNATURE) continue;
    const path = join(dir, name);
    files[name] = { bytes: statSync(path).size, sha256: await sha256File(path) };
  }
  writeManifest(
    dir,
    {
      version,
      gitSha,
      builtAt: builtAt ?? new Date().toISOString(),
      files,
      hosts,
      thirdParty,
    },
    key,
  );
  return { files: Object.keys(files).length, hosts: hosts.length };
}

/** The Mac app's files in a release: the zip, its block map, the disk image and their feed. */
const MAC_APP =
  /^(?:Patch-[\d.]+-arm64(?:-mac\.zip(?:\.blockmap)?|\.dmg)|latest-mac\.yml|desktop-latest\.json)$/;

/**
 * Swap the Mac app in a signed release for the one in `appDir` and sign its manifest
 * again. Every other file must still be exactly what the manifest was signed over: the
 * version, the commit and what is said of them do not change. An app older than the one
 * the release has is refused: two can be on their way at once, and a failed one run again.
 */
export async function replaceMacApp({ dir, appDir, releaseKeyPath, repoRoot = REPO_ROOT }) {
  const key = releaseKey(releaseKeyPath, repoRoot);
  const app = readdirSync(appDir).sort();
  const stray = app.filter((name) => !MAC_APP.test(name));
  if (stray.length > 0) throw new Error(`not part of a Mac app: ${stray.join(', ')}`);
  const { version, file, dmg } = JSON.parse(
    readFileSync(join(appDir, 'desktop-latest.json'), 'utf8'),
  );
  for (const name of [file, `${file}.blockmap`, dmg, 'latest-mac.yml']) {
    if (!app.includes(name)) throw new Error(`the Mac app has no ${name}`);
  }

  const manifest = JSON.parse(readFileSync(join(dir, MANIFEST), 'utf8'));
  if (manifest.files['desktop-latest.json']) {
    const has = JSON.parse(readFileSync(join(dir, 'desktop-latest.json'), 'utf8')).version;
    if (version.localeCompare(has, 'en', { numeric: true }) < 0)
      throw new Error(`the release already has a newer Mac app: ${has}, not ${version}`);
  }
  const kept = Object.entries(manifest.files).filter(([name]) => !MAC_APP.test(name));
  for (const [name, { sha256 }] of kept) {
    if ((await sha256File(join(dir, name))) !== sha256)
      throw new Error(`${name} is not the file the release was signed over`);
  }
  for (const name of readdirSync(dir)) if (MAC_APP.test(name)) rmSync(join(dir, name));
  for (const name of app) {
    copyFileSync(join(appDir, name), join(dir, name));
    kept.push([
      name,
      { bytes: statSync(join(dir, name)).size, sha256: await sha256File(join(dir, name)) },
    ]);
  }
  const files = Object.fromEntries(kept.sort(([a], [b]) => (a < b ? -1 : 1)));
  writeManifest(dir, { ...manifest, files }, key);
  return { version: manifest.version, app: file };
}

/**
 * Sign a release already signed as the stable one, with the stable key too once there is one.
 * Nothing else its manifest says changes.
 */
export function signStable({ dir, releaseKeyPath, stableKeyPath, repoRoot = REPO_ROOT }) {
  const keys = [releaseKey(releaseKeyPath, repoRoot)];
  const pub = 'patch-stable.pub';
  if (existsSync(join(repoRoot, 'release', pub)))
    keys.push(pinnedKey('PATCH_STABLE_SIGNING_KEY', stableKeyPath, pub, repoRoot));
  const manifest = JSON.parse(readFileSync(join(dir, MANIFEST), 'utf8'));
  writeManifest(dir, { ...manifest, channel: 'stable' }, ...keys);
  return { version: manifest.version };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [dir, ...rest] = process.argv.slice(2);
  const arg = (flag) => (rest.includes(flag) ? rest[rest.indexOf(flag) + 1] : undefined);
  const releaseKeyPath = process.env.PATCH_RELEASE_SIGNING_KEY;
  const appDir = arg('--mac-app');
  try {
    if (appDir) {
      const done = await replaceMacApp({ dir, appDir, releaseKeyPath });
      process.stdout.write(`sign-release: ${done.version} signed again with ${done.app}\n`);
      process.exit(0);
    }
    if (rest.includes('--stable')) {
      const { version } = signStable({
        dir,
        releaseKeyPath,
        stableKeyPath: process.env.PATCH_STABLE_SIGNING_KEY,
      });
      process.stdout.write(`sign-release: ${version} signed as stable\n`);
      process.exit(0);
    }
    const done = await signRelease({
      dir,
      version: arg('--version'),
      gitSha: arg('--git-sha'),
      releaseKeyPath,
      artifactKeyPath: process.env.PATCH_ARTIFACT_SIGNING_KEY,
      updateKeyPath: process.env.PATCH_UPDATE_SIGNING_KEY,
    });
    process.stdout.write(
      `sign-release: ${done.files} files and ${done.hosts} host builds signed as ${arg('--version')}\n`,
    );
  } catch (err) {
    process.stderr.write(`sign-release: ${err.message}\n`);
    process.exit(1);
  }
}
