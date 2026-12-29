#!/usr/bin/env node
// A fingerprint of everything native in the phone app, recorded against the
// runtimeVersion it shipped under (apps/mobile/native-fingerprint.json).
//
// An over-the-air update reaches every installed APK with the same
// runtimeVersion. If the native code changes and the runtime is not bumped, the
// new JS reaches older APKs that lack what it calls. On 10 Dec, Silero VAD and
// streamed reply audio were added to PatchDirectCallModule under 0.3.1; phones
// still on the morning's 0.3.1 APK got the JS by OTA and every direct call
// failed with "undefined is not a function". The test beside this file fails
// when the fingerprint moves while the runtime stays put.
//
//   node scripts/native-fingerprint.mjs --update   record the current fingerprint
//                                                  (after bumping runtimeVersion)

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runtimeVersionOf } from './build-mobile-update.mjs';
import { isMain } from './lib/is-main.mjs';

const MOBILE = 'apps/mobile';
export const RECORD = join(MOBILE, 'native-fingerprint.json');

/** The JVM tests, which no APK carries: the committed ones and the source they are copied from. */
const TESTS = [`${MOBILE}/android/app/src/test/`, `${MOBILE}/plugins/native-test/`];

/** The committed Android project and the native config plugins, without the tests. */
function nativeFiles() {
  const out = execFileSync('git', ['ls-files', '-co', '--exclude-standard', `${MOBILE}/android`, `${MOBILE}/plugins`], {
    encoding: 'utf8',
  });
  return out
    .split('\n')
    .filter(Boolean)
    .filter((f) => !TESTS.some((dir) => f.startsWith(dir)))
    .filter((f) => existsSync(f))
    .sort();
}

/** Dependencies that bring Android code of their own, with their versions. */
function nativeDependencies() {
  const pkg = JSON.parse(readFileSync(join(MOBILE, 'package.json'), 'utf8'));
  return Object.entries(pkg.dependencies ?? {})
    .filter(([name]) => existsSync(join(MOBILE, 'node_modules', name, 'android')))
    .map(([name, version]) => `${name}@${version}`)
    .sort();
}

export function nativeFingerprint() {
  const h = createHash('sha256');
  for (const f of nativeFiles()) {
    h.update(f).update('\0').update(readFileSync(f)).update('\0');
  }
  for (const d of nativeDependencies()) h.update(d).update('\n');
  return h.digest('hex');
}

export function readRecord() {
  return JSON.parse(readFileSync(RECORD, 'utf8'));
}

if (isMain(import.meta.url)) {
  if (!process.argv.includes('--update')) {
    console.log(JSON.stringify({ runtimeVersion: runtimeVersionOf(), fingerprint: nativeFingerprint() }, null, 2));
  } else {
    const record = { runtimeVersion: runtimeVersionOf(), fingerprint: nativeFingerprint() };
    writeFileSync(RECORD, JSON.stringify(record, null, 2) + '\n');
    console.log(`recorded ${record.runtimeVersion} ${record.fingerprint}`);
  }
}
