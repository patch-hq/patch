// What the scripts that take a published Patch Voice release in (carry-voice.mjs, promote-voice.mjs,
// check-voice-carried.mjs) agree on: what it is, and how it is checked. Node's own modules only: the jobs
// that use it hold keys or write to a release.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const VOICE_MANIFEST = 'voice-release.json';
export const VOICE_SIGNATURE = 'voice-release.json.sig';
export const VOICE_APP = 'patch-voice';
/** Voice's own APK. Never `patch-voice-<v>.apk`, which is the name of the copy Patch's release carries. */
export const voiceApk = (version) => `patch-voice-app-${version}.apk`;
/** The copy Patch's release carries for installs from before Patch Voice was separate. */
export const carriedApk = (patchVersion) => `patch-voice-${patchVersion}.apk`;

export const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
export const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

/** The two signatures of a stable release, split: a stable one carries the release key's then the stable key's. */
function signatures(text) {
  return text.match(/-----BEGIN SSH SIGNATURE-----[\s\S]*?-----END SSH SIGNATURE-----\n?/g) ?? [];
}

/**
 * Refuse a Voice release whose manifest the release key did not sign, and one whose manifest says it is
 * stable without the stable key's signature too. `ssh-keygen`, as the install scripts verify. Resolves to
 * the parsed manifest.
 */
export function verifyVoiceDir(dir, repoRoot, { stable = false } = {}) {
  const manifest = join(dir, VOICE_MANIFEST);
  const sigs = signatures(readFileSync(join(dir, VOICE_SIGNATURE), 'utf8'));
  const work = mkdtempSync(join(tmpdir(), 'voice-verify-'));
  const pub = (name) =>
    readFileSync(join(repoRoot, 'release', `patch-${name}.pub`), 'utf8')
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .join(' ');
  const verify = (name, sig) => {
    writeFileSync(join(work, `${name}.signers`), `patch-release ${pub(name)}\n`);
    writeFileSync(join(work, `${name}.sig`), sig);
    try {
      execFileSync(
        'ssh-keygen',
        [
          '-Y',
          'verify',
          '-f',
          join(work, `${name}.signers`),
          '-I',
          'patch-release',
          '-n',
          'patch-release',
          '-s',
          join(work, `${name}.sig`),
        ],
        { input: readFileSync(manifest), stdio: ['pipe', 'ignore', 'pipe'] },
      );
    } catch (err) {
      throw new Error(
        `${VOICE_MANIFEST} is not signed by the ${name} key: ${err.stderr?.toString().trim() || err.message}`,
      );
    }
  };
  try {
    if (sigs.length === 0) throw new Error(`${VOICE_SIGNATURE} holds no signature`);
    verify('release', sigs[0]);
    const body = json(manifest);
    if (body.app !== VOICE_APP)
      throw new Error(`${VOICE_MANIFEST} is not a release of Patch Voice`);
    if (stable) {
      if (body.channel !== 'stable') throw new Error(`${VOICE_MANIFEST} is not signed as stable`);
      if (sigs.length < 2) throw new Error(`${VOICE_SIGNATURE} has no signature of the stable key`);
      verify('stable', sigs[1]);
    } else if (body.channel === 'stable') {
      // A stable manifest also needs its second signature wherever it is read.
      if (sigs.length < 2)
        throw new Error(
          `${VOICE_MANIFEST} says stable, and ${VOICE_SIGNATURE} has no signature of the stable key`,
        );
      verify('stable', sigs[1]);
    }
    return body;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Every file of the manifest is in the folder with its signed digest, and nothing else is. */
export function checkVoiceFiles(dir, manifest, names) {
  const kept = Object.entries(manifest.files);
  for (const [name, { sha256: want }] of kept) {
    if (!names.includes(name)) throw new Error(`${name} is signed but not here`);
    if (sha256(join(dir, name)) !== want)
      throw new Error(`${name} is not the file ${VOICE_MANIFEST} was signed over`);
  }
  const stray = names.filter(
    (n) => n !== VOICE_MANIFEST && n !== VOICE_SIGNATURE && !(n in manifest.files),
  );
  if (stray.length > 0) throw new Error(`${stray.join(', ')} is not signed by ${VOICE_MANIFEST}`);
}
