#!/usr/bin/env node
// Build the Patch TV APK (apps/tv) for a release.
//
//   node scripts/build-tv-apk.mjs --version <v> --sha <gitSha> --built-at <iso> --out <dir>
//
// Run by the GitHub release workflow (.github/workflows/release.yml). Signed
// with the same release key as the phone app, from ~/.patch-mobile-credentials,
// so one key vouches for every Patch APK. Writes `patch-tv-<version>.apk` and
// `tv-latest.json` into <dir>: the sidecar the TV app reads to see whether it
// is behind (apps/tv Update.kt). The TV's self-update compares versionCode, so
// that must rise with every release.

import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { isMain } from './lib/is-main.mjs';
import { signingFromCredentials } from './build-apk-local.mjs';

export const TV_APK_OUTPUT = 'apps/tv/app/build/outputs/apk/release/app-release.apk';

/**
 * An Android versionCode that rises with the build: `<major>.<minor>.<commits>`
 * as major·10,000,000 + minor·100,000 + commits. Android compares only this
 * number, so a release that did not raise it would never be offered.
 */
export function tvVersionCode(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!m) throw new Error(`not a release version: ${version}`);
  const [major, minor, patch] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (major > 200 || minor > 99 || patch > 99_999)
    throw new Error(`${version} does not fit a versionCode`);
  return major * 10_000_000 + minor * 100_000 + patch;
}

/** What `tv-latest.json` says about a build. */
export function tvSidecar({ version, sha, builtAt }) {
  return {
    version,
    versionCode: tvVersionCode(version),
    gitSha: sha,
    builtAt,
    file: `patch-tv-${version}.apk`,
  };
}

export function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    if (!key?.startsWith('--') || argv[i + 1] === undefined)
      throw new Error(`bad argument: ${key}`);
    out[key.slice(2)] = argv[i + 1];
  }
  for (const k of ['version', 'sha', 'built-at', 'out']) {
    if (!out[k]) throw new Error(`--${k} is required`);
  }
  return { version: out.version, sha: out.sha, builtAt: out['built-at'], out: out.out };
}

/** The gradle properties that carry the version and the signing key. */
export function gradleProps({ version, signing, keystore }) {
  return [
    `-PPATCH_TV_VERSION_NAME=${version}`,
    `-PPATCH_TV_VERSION_CODE=${tvVersionCode(version)}`,
    `-PPATCH_TV_STORE_FILE=${keystore}`,
    `-PPATCH_TV_STORE_PASSWORD=${signing.storePassword}`,
    `-PPATCH_TV_KEY_ALIAS=${signing.keyAlias}`,
    `-PPATCH_TV_KEY_PASSWORD=${signing.keyPassword}`,
  ];
}

if (isMain(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const creds = join(homedir(), '.patch-mobile-credentials');
  const keystore = join(creds, 'patch-upload.keystore');
  const signing = signingFromCredentials(
    JSON.parse(readFileSync(join(creds, 'credentials.json'), 'utf8')),
  );
  execFileSync(
    './gradlew',
    [
      '--no-daemon',
      ':app:assembleRelease',
      ...gradleProps({ version: args.version, signing, keystore }),
    ],
    {
      cwd: join(repo, 'apps/tv'),
      stdio: 'inherit',
    },
  );
  mkdirSync(args.out, { recursive: true });
  const sidecar = tvSidecar(args);
  copyFileSync(join(repo, TV_APK_OUTPUT), join(args.out, sidecar.file));
  writeFileSync(join(args.out, 'tv-latest.json'), `${JSON.stringify(sidecar)}\n`);
  console.log(`##apk ${join(args.out, sidecar.file)}`);
}
