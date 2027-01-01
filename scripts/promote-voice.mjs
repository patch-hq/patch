#!/usr/bin/env node
// Checks that a development release of Patch Voice can be stable, and prints the manifest to sign.
//
//   node scripts/promote-voice.mjs check    <dir> <version>   the development release, as published
//   node scripts/promote-voice.mjs manifest <dir> <version>   prints voice-release.json as stable
//   node scripts/promote-voice.mjs signed   <dir> <version>   the same files once signed as stable
//
// Run by promote-voice.yml, as promote.mjs is by promote.yml: before the approval, and once signed. The
// stable release is the development one's files published again under `v<version>`, its
// voice-release.json saying `channel: stable` and carrying the stable key's signature too, exactly as
// a stable Patch release is; a server on the stable channel takes nothing else (isStableRelease).
//
// <dir> is the release as downloaded. Nothing in it is run. Imports only Node's own modules and the
// scripts beside it.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from './lib/is-main.mjs';
import { stableManifest } from './promote.mjs';
import {
  checkVoiceFiles,
  json,
  verifyVoiceDir,
  voiceApk,
  VOICE_MANIFEST,
} from './lib/voice-release.mjs';

/** Patch Voice's repository; a test passes its own. */
export const VOICE_REPO = 'patch-hq/patch-voice';
const REPO_ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');

/** What a release of `version` must say about itself, stable or not. */
function checkRelease(dir, version, repoRoot, stable, repo = VOICE_REPO) {
  const manifest = verifyVoiceDir(dir, repoRoot, { stable });
  if (manifest.version !== version)
    throw new Error(`${VOICE_MANIFEST} is for ${manifest.version}, not ${version}`);
  const names = readdirSync(dir);
  checkVoiceFiles(dir, manifest, names);
  const sidecar = json(join(dir, 'voice-latest.json'));
  if (sidecar.version !== version || sidecar.file !== voiceApk(version))
    throw new Error(`voice-latest.json does not describe Patch Voice ${version}`);
  // Where the bundle and the APK were built: the development tag, and Voice's own repository.
  if (sidecar.tag !== `dev-${version}`)
    throw new Error(`voice-latest.json says ${sidecar.tag}, not dev-${version}`);
  if (sidecar.repo !== repo) throw new Error(`voice-latest.json says ${sidecar.repo}`);
  return manifest;
}

export function checkDevelopment({ dir, version, repoRoot = REPO_ROOT, repo }) {
  const manifest = checkRelease(dir, version, repoRoot, false, repo);
  if (manifest.channel === 'stable') throw new Error(`Patch Voice ${version} is already stable`);
  return manifest;
}

export function manifestToSign({ dir, version, repoRoot = REPO_ROOT, repo }) {
  checkDevelopment({ dir, version, repoRoot, repo });
  return stableManifest(readFileSync(join(dir, VOICE_MANIFEST), 'utf8'));
}

export function checkSigned({ dir, version, repoRoot = REPO_ROOT, repo }) {
  return checkRelease(dir, version, repoRoot, true, repo);
}

if (isMain(import.meta.url)) {
  const [step, dir, version] = process.argv.slice(2);
  try {
    if (step === 'check') checkDevelopment({ dir, version });
    else if (step === 'manifest') process.stdout.write(manifestToSign({ dir, version }));
    else if (step === 'signed') checkSigned({ dir, version });
    else throw new Error(`unknown step: ${step}`);
  } catch (err) {
    process.stderr.write(`promote-voice: ${err.message}\n`);
    process.exit(1);
  }
}
