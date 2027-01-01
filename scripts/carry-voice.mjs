#!/usr/bin/env node
// Carries the newest signed Patch Voice into a Patch release that is about to be signed, for the
// installs of Patch Voice from before it was a separate app. Run by the `sign` job of release.yml
// after carry-apps.sh; it holds no key and changes nothing that is signed yet.
//
//   node scripts/carry-voice.mjs <patch-assets-dir> <voice-release-dir> --version <Patch version>
//
// Those installs look for `android-voice-latest.json` in Patch's release, read the APK it names,
// `patch-voice-<the Patch release's version>.apk`, and check it against Patch's own release.json
// (older builds of apps/mobile/src/lib/updateCheck.ts). Until they have moved to the separate
// app, each Patch release carries the newest Voice under those names, so the first one they see
// after Voice's own release is a newer build on a new runtime, which they offer to install, and
// before it the last one they had.
//
// The name is the Patch release's version, which can equal Voice's own version with other bytes:
// Voice's own APK is `patch-voice-app-<v>.apk` everywhere, so the two never meet in one folder.
// The sidecar says what the APK really is: Voice's version, not Patch's. Those installs work out
// "newer" from Patch's signed version and the runtime, and ignore it.
//
// It refuses to carry a Voice whose versionCode is lower than the build already carried: Android
// refuses such an update, and the installs would be offered it for ever. Equal is the same build.
//
// <voice-release-dir> is Voice's published release, downloaded as it is published, verified by
// lib/voice-release.mjs: signed by the release key, says `app: "patch-voice"`, every file as signed.
// Nothing in it is run. Imports only Node's own modules.

import { copyFileSync, existsSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  carriedApk,
  checkVoiceFiles,
  json,
  verifyVoiceDir,
  voiceApk,
} from './lib/voice-release.mjs';

const REPO_ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');

/** As scripts/version.mjs: `<major>.<minor>.<n>` in the order Android compares it. */
export function versionCode(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version ?? '');
  if (!m) throw new Error(`not a release version: ${version}`);
  return Number(m[1]) * 10_000_000 + Number(m[2]) * 100_000 + Number(m[3]);
}

export function carryVoice({ dir, voiceDir, version, repoRoot = REPO_ROOT }) {
  versionCode(version);
  const voice = verifyVoiceDir(voiceDir, repoRoot);
  checkVoiceFiles(voiceDir, voice, readdirSync(voiceDir));
  const sidecar = json(join(voiceDir, 'voice-latest.json'));
  if (sidecar.file !== voiceApk(voice.version) || sidecar.version !== voice.version)
    throw new Error(`voice-latest.json does not describe the signed Patch Voice ${voice.version}`);
  // What the release already carries (carry-apps.sh): a build from before Voice was separate, or an earlier Voice.
  const legacy = join(dir, 'android-voice-latest.json');
  if (existsSync(legacy)) {
    const have = json(legacy).version;
    if (versionCode(voice.version) < versionCode(have))
      throw new Error(
        `Patch Voice ${voice.version} is older than the ${have} this release already carries: installs would be refused it`,
      );
  }
  const file = carriedApk(version);
  // Where to find it is this release's own tag, and which release is the phone's Patch's.
  const { repo, tag, ...about } = sidecar;
  writeFileSync(join(dir, 'android-voice-latest.json'), `${JSON.stringify({ ...about, file })}\n`);
  copyFileSync(join(voiceDir, sidecar.file), join(dir, file));
  return { voiceVersion: voice.version, file };
}

// By real path, so a symlinked invocation still runs the body.
if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  const [dir, voiceDir, ...rest] = process.argv.slice(2);
  const version = rest[rest.indexOf('--version') + 1];
  try {
    const done = carryVoice({ dir, voiceDir, version });
    process.stdout.write(`carry-voice: Patch Voice ${done.voiceVersion} carried as ${done.file}\n`);
  } catch (err) {
    process.stderr.write(`carry-voice: ${err.message}\n`);
    process.exit(1);
  }
}
