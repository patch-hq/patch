#!/usr/bin/env node
// Checks that the Patch Voice a Patch release carries (carry-voice.mjs) has been promoted, before that
// Patch release is made stable.
//
//   node scripts/check-voice-carried.mjs <patch-release-dir> [--voice <dir>] [--last <dir>]
//
// A Patch release is carried a Voice when it is made: the newest of any kind, a development build
// too. Promoting it republishes those files as stable, so without this a stable server would serve
// a Voice build nobody approved as stable to the installs that read it from Patch's release. The
// carried APK must be byte for byte one of:
//   - the APK of the newest STABLE Patch Voice release (--voice: its files, its manifest signed by both keys), or
//   - the one the last stable Patch release carried (--last: that release's files), which is
//     what a stable server serves already, so promoting changes nothing about Voice.
// Otherwise promote Patch Voice first (promote-voice.yml), and then Patch.
//
// <patch-release-dir> is the development release as checked by check-release.sh, so the digests in its
// release.json are the files'. Node's own modules only.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from './lib/is-main.mjs';
import { json, verifyVoiceDir, voiceApk } from './lib/voice-release.mjs';

const REPO_ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');

/** The digest of the Voice APK a Patch release carries, or null when it carries none. */
function carried(dir) {
  const sidecar = join(dir, 'android-voice-latest.json');
  if (!existsSync(sidecar)) return null;
  const file = json(sidecar).file;
  const signed = json(join(dir, 'release.json')).files?.[file]?.sha256;
  if (!signed)
    throw new Error(
      `${dir}/release.json does not sign ${file}, which android-voice-latest.json names`,
    );
  return { file, sha256: signed };
}

export function checkCarried({ dir, voiceDir, lastDir, repoRoot = REPO_ROOT }) {
  const have = carried(dir);
  if (!have) return { carried: null };
  const allowed = new Map();
  if (voiceDir) {
    const manifest = verifyVoiceDir(voiceDir, repoRoot, { stable: true });
    allowed.set(
      manifest.files[voiceApk(manifest.version)]?.sha256,
      `the stable Patch Voice ${manifest.version}`,
    );
  }
  if (lastDir) {
    const last = carried(lastDir);
    if (last) allowed.set(last.sha256, 'what the last stable Patch release carries');
  }
  const why = allowed.get(have.sha256);
  if (!why) {
    throw new Error(
      `${dir} carries ${have.file}, which is neither the newest stable Patch Voice nor what the last stable Patch release carries: ` +
        'promote that Patch Voice first, or release Patch again with one that is',
    );
  }
  return { carried: have.file, is: why };
}

if (isMain(import.meta.url)) {
  const [dir, ...rest] = process.argv.slice(2);
  const arg = (flag) => (rest.includes(flag) ? rest[rest.indexOf(flag) + 1] : undefined);
  try {
    const done = checkCarried({ dir, voiceDir: arg('--voice'), lastDir: arg('--last') });
    process.stdout.write(
      done.carried
        ? `check-voice-carried: ${done.carried} is ${done.is}\n`
        : 'check-voice-carried: no Patch Voice is carried\n',
    );
  } catch (err) {
    process.stderr.write(`check-voice-carried: ${err.message}\n`);
    process.exit(1);
  }
}
