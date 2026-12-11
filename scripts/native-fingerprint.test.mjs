// Native code may not change under a runtimeVersion that has already shipped:
// an OTA would carry JS that calls it to APKs without it. See native-fingerprint.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runtimeVersionOf } from './build-mobile-update.mjs';
import { nativeFingerprint, readRecord } from './native-fingerprint.mjs';

test('native code changes come with a runtimeVersion bump', () => {
  const record = readRecord();
  const runtime = runtimeVersionOf();
  const fingerprint = nativeFingerprint();
  if (record.runtimeVersion === runtime) {
    assert.equal(
      fingerprint,
      record.fingerprint,
      `the phone's native code changed but runtimeVersion is still ${runtime}. Bump runtimeVersion and version in ` +
        'apps/mobile/app.config.ts, run `pnpm native:prebuild` in apps/mobile, then `node scripts/native-fingerprint.mjs --update`.',
    );
  } else {
    assert.fail(
      `runtimeVersion is ${runtime} but the fingerprint was recorded for ${record.runtimeVersion}: ` +
        'run `node scripts/native-fingerprint.mjs --update` and commit apps/mobile/native-fingerprint.json.',
    );
  }
});
