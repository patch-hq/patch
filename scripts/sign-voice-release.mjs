#!/usr/bin/env node
// Signs a release of Patch Voice (spec/11 § Patch Voice, docs/release.md of patch-hq/patch-voice).
// Run by the `sign` job of sign-voice.yml over the folder of files about to be published, and by
// nothing else. The key stays in THIS repository: Patch Voice's own workflow hands over files, and
// this turns them into a release the project key vouches for.
//
// It imports only Node's own modules and the sibling scripts of this repository's main branch:
// the job that holds the signing keys installs no dependencies and runs nothing from what was
// handed over. The folder is data. It is checked here, file by file, before anything is signed.
//
//   node scripts/sign-voice-release.mjs <dir> --version 0.3.1234 --git-sha abc1234 --tag dev-0.3.1234
//
//   PATCH_RELEASE_SIGNING_KEY   path to the project release key (Ed25519, PKCS8 PEM)
//   PATCH_UPDATE_SIGNING_KEY    path to the update key (RSA, PEM) whose certificate the app carries
//
// <dir> holds exactly: patch-voice-app-<version>.apk (already signed by apksigner with the app key),
// voice-latest.json and voice-mobile-update.json. It writes the bundle's signature and
// voice-release.json with `.sig`, whose `app` says `patch-voice`.

import { readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { REPO_ROOT, releaseKey, sha256File, signMobileUpdate, sshSign } from './sign-release.mjs';
import { fileURLToPath } from 'node:url';

export const VOICE_RELEASE_REPO = 'patch-hq/patch-voice';
export const VOICE_RUNTIME_PREFIX = 'voice-';
export const VOICE_PACKAGE = 'dev.patchhq.voice';
const MANIFEST = 'voice-release.json';
const SIGNATURE = 'voice-release.json.sig';

/** `mobile-update-<md5>.<ext>`, as Patch's buildManifest names a bundle's files. */
const BUNDLE_FILE = /^mobile-update-[0-9a-f]{32}\.[A-Za-z0-9]+$/;
const apkName = (version) => `patch-voice-app-${version}.apk`;
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));

/**
 * Refuse the folder unless it is exactly what a Voice release is: the three files, for this
 * version, tag and repository, with a runtime that cannot be Patch's own.
 */
export function checkVoiceInputs({ dir, version, tag, repo = VOICE_RELEASE_REPO }) {
  if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) throw new Error(`not a release version: ${version}`);
  if (!/^(dev-|v)\d+\.\d+\.\d+$/.test(tag ?? '') || !tag.endsWith(version))
    throw new Error(`the tag ${tag} is not the tag of ${version}`);
  const want = [apkName(version), 'voice-latest.json', 'voice-mobile-update.json'];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile()) throw new Error(`${entry.name} is not a file: a release is a flat folder`);
  }
  // The bundle's own files stay on the release, where the signed bundle manifest's URLs point; each is
  // named by its content and held to its digest here like the rest.
  const have = readdirSync(dir);
  const stray = have.filter((n) => !want.includes(n) && !BUNDLE_FILE.test(n));
  const missing = want.filter((n) => !have.includes(n));
  if (stray.length > 0 || missing.length > 0)
    throw new Error(
      `the folder holds ${have.join(', ')}; a Voice release holds ${want.join(', ')} and the bundle's files (${stray.length > 0 ? `not ${stray.join(', ')}` : `no ${missing.join(', ')}`})`,
    );
  const sidecar = json(join(dir, 'voice-latest.json'));
  const update = json(join(dir, 'voice-mobile-update.json'));
  const say = (name, got, expected) => {
    if (got !== expected) throw new Error(`${name} says ${got}, not ${expected}`);
  };
  say('voice-latest.json version', sidecar.version, version);
  say('voice-latest.json file', sidecar.file, apkName(version));
  say('voice-latest.json repo', sidecar.repo, repo);
  say('voice-latest.json tag', sidecar.tag, tag);
  if (
    typeof sidecar.runtimeVersion !== 'string' ||
    !sidecar.runtimeVersion.startsWith(VOICE_RUNTIME_PREFIX)
  )
    throw new Error(
      `the runtime ${sidecar.runtimeVersion} does not start with ${VOICE_RUNTIME_PREFIX}`,
    );
  say('voice-mobile-update.json runtime', update.runtimeVersion, sidecar.runtimeVersion);
  say('voice-mobile-update.json version', update.version, version);
  if (update.platform !== 'android') throw new Error('voice-mobile-update.json is not for android');
  if (update.signature) throw new Error('voice-mobile-update.json arrived signed: it must not');
  const bundle = JSON.parse(update.manifest);
  say('the bundle manifest runtime', bundle.runtimeVersion, sidecar.runtimeVersion);
  checkBundleFiles({ dir, bundle, repo, tag });
  return { sidecar, update };
}

/**
 * The bundle's manifest is signed next, and a phone downloads whatever its URLs name and runs it. So
 * each URL must be a file of THIS release in THIS repository, the file must be in the folder, and it
 * must be the bytes the manifest's hash and key say: the bundle is exactly what is in the release, and
 * it cannot name a file from anywhere else. Every bundle file in the folder must be named by it too.
 */
export function checkBundleFiles({ dir, bundle, repo, tag }) {
  const base = `https://github.com/${repo}/releases/download/${tag}/`;
  const entries = [
    ['launchAsset', bundle.launchAsset],
    ...(bundle.assets ?? []).map((a, i) => [`assets[${i}]`, a]),
  ];
  if (!bundle.launchAsset) throw new Error('the bundle manifest has no launchAsset');
  const named = new Set();
  for (const [what, asset] of entries) {
    const url = asset?.url;
    if (typeof url !== 'string' || !url.startsWith(base))
      throw new Error(`the bundle manifest's ${what} is at ${url}, not in ${base}`);
    const name = url.slice(base.length);
    if (!BUNDLE_FILE.test(name))
      throw new Error(`the bundle manifest's ${what} names ${name}, which is not a bundle file`);
    if (!readdirSync(dir).includes(name))
      throw new Error(`the bundle manifest's ${what} names ${name}, which is not in the release`);
    const bytes = readFileSync(join(dir, name));
    if (createHash('sha256').update(bytes).digest('base64url') !== asset.hash)
      throw new Error(`${name} is not the file the bundle manifest's hash says`);
    if (
      createHash('md5').update(bytes).digest('hex') !== asset.key ||
      !name.startsWith(`mobile-update-${asset.key}.`)
    )
      throw new Error(`${name} is not named by the content the bundle manifest's key says`);
    named.add(name);
  }
  const stray = readdirSync(dir).filter((n) => BUNDLE_FILE.test(n) && !named.has(n));
  if (stray.length > 0)
    throw new Error(
      `${stray.join(', ')} is in the release but the bundle manifest does not name it`,
    );
}

export async function signVoiceRelease({
  dir,
  version,
  gitSha,
  tag,
  releaseKeyPath,
  updateKeyPath,
  builtAt,
  repoRoot = REPO_ROOT,
  repo = VOICE_RELEASE_REPO,
}) {
  if (!gitSha) throw new Error('no commit given for the release');
  checkVoiceInputs({ dir, version, tag, repo });
  const key = releaseKey(releaseKeyPath, repoRoot);
  const certificate = join(repoRoot, 'apps', 'mobile', 'certs', 'certificate.pem');
  signMobileUpdate(
    join(dir, 'voice-mobile-update.json'),
    updateKeyPath,
    readFileSync(certificate, 'utf8'),
  );
  const files = {};
  for (const name of readdirSync(dir).sort()) {
    files[name] = {
      bytes: statSync(join(dir, name)).size,
      sha256: await sha256File(join(dir, name)),
    };
  }
  const body = `${JSON.stringify(
    {
      version,
      gitSha,
      builtAt: builtAt ?? new Date().toISOString(),
      app: 'patch-voice',
      files,
      hosts: [],
      thirdParty: {},
    },
    null,
    2,
  )}\n`;
  writeFileSync(join(dir, MANIFEST), body);
  writeFileSync(join(dir, SIGNATURE), sshSign(Buffer.from(body), key));
  return { files: Object.keys(files).length };
}

// By real path, so a symlinked invocation still runs the body.
if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  const [dir, ...rest] = process.argv.slice(2);
  const arg = (flag) => (rest.includes(flag) ? rest[rest.indexOf(flag) + 1] : undefined);
  try {
    const done = await signVoiceRelease({
      dir,
      version: arg('--version'),
      gitSha: arg('--git-sha'),
      tag: arg('--tag'),
      releaseKeyPath: process.env.PATCH_RELEASE_SIGNING_KEY,
      updateKeyPath: process.env.PATCH_UPDATE_SIGNING_KEY,
    });
    process.stdout.write(`sign-voice-release: ${done.files} files signed as ${arg('--version')}\n`);
  } catch (err) {
    process.stderr.write(`sign-voice-release: ${err.message}\n`);
    process.exit(1);
  }
}
