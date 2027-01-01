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
// <voice-release-dir> is Voice's published release, downloaded as it is published. It is checked
// here as it is checked everywhere: its manifest is signed by the project release key (ssh-keygen,
// as the install scripts verify), says `app: "patch-voice"`, and holds the APK and sidecar to
// their digests. Nothing in it is run. Imports only Node's own modules.

import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const MANIFEST = 'voice-release.json';
const SIGNATURE = 'voice-release.json.sig';
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

/** Refuse a Voice release whose manifest the release key did not sign. */
function verifySigned(voiceDir, repoRoot) {
  const work = mkdtempSync(join(tmpdir(), 'voice-verify-'));
  try {
    const pub = readFileSync(join(repoRoot, 'release', 'patch-release.pub'), 'utf8')
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .join(' ');
    writeFileSync(join(work, 'signers'), `patch-release ${pub}\n`);
    execFileSync(
      'ssh-keygen',
      [
        '-Y',
        'verify',
        '-f',
        join(work, 'signers'),
        '-I',
        'patch-release',
        '-n',
        'patch-release',
        '-s',
        join(voiceDir, SIGNATURE),
      ],
      { input: readFileSync(join(voiceDir, MANIFEST)), stdio: ['pipe', 'ignore', 'pipe'] },
    );
  } catch (err) {
    throw new Error(
      `${MANIFEST} is not signed by the release key: ${err.stderr?.toString().trim() || err.message}`,
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export function carryVoice({ dir, voiceDir, version, repoRoot = REPO_ROOT }) {
  if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) throw new Error(`not a release version: ${version}`);
  verifySigned(voiceDir, repoRoot);
  const voice = json(join(voiceDir, MANIFEST));
  if (voice.app !== 'patch-voice') throw new Error(`${MANIFEST} is not a release of Patch Voice`);
  const sidecar = json(join(voiceDir, 'voice-latest.json'));
  if (sidecar.file !== `patch-voice-${voice.version}.apk` || sidecar.version !== voice.version)
    throw new Error(`voice-latest.json does not describe the signed Patch Voice ${voice.version}`);
  for (const name of [sidecar.file, 'voice-latest.json']) {
    if (sha256(join(voiceDir, name)) !== voice.files[name]?.sha256)
      throw new Error(`${name} is not the file the Voice release was signed over`);
  }
  const file = `patch-voice-${version}.apk`;
  // What older installs read: the file is named for the Patch release, and the runtime tells them
  // it is another app to install. Where to find it is this release's own tag.
  const { repo, tag, ...about } = sidecar;
  writeFileSync(
    join(dir, 'android-voice-latest.json'),
    `${JSON.stringify({ ...about, version, file })}\n`,
  );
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
