import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gradleProps, parseArgs, tvSidecar } from './build-tv-apk.mjs';
import { apkVersionCode } from './version.mjs';

test('the version code rises with every commit and with the headline', () => {
  assert.equal(apkVersionCode('1.1.2371'), 10_000_000 + 100_000 + 2371);
  assert.ok(apkVersionCode('1.1.2372') > apkVersionCode('1.1.2371'));
  assert.ok(apkVersionCode('1.2.0') > apkVersionCode('1.1.99999'));
});

test('a version that is not a release version is refused', () => {
  assert.throws(() => apkVersionCode('1.1'), /not a release version/);
  assert.throws(() => apkVersionCode('1.1.2371-rc1'), /not a release version/);
  assert.throws(() => apkVersionCode('1.1.100000'), /does not fit/);
});

test('the sidecar names the file the TV downloads and its code', () => {
  assert.deepEqual(tvSidecar({ version: '1.1.2371', sha: 'abc', builtAt: 't' }), {
    version: '1.1.2371',
    versionCode: 10_102_371,
    gitSha: 'abc',
    builtAt: 't',
    file: 'patch-tv-1.1.2371.apk',
  });
});

test('arguments are all required', () => {
  assert.throws(() => parseArgs(['--version', '1.1.1']), /--sha is required/);
  assert.deepEqual(parseArgs(['--version', 'v', '--sha', 's', '--built-at', 'b', '--out', 'o']), {
    version: 'v',
    sha: 's',
    builtAt: 'b',
    out: 'o',
  });
});

test('gradle gets the version and the signing as properties', () => {
  const props = gradleProps({
    version: '1.1.2371',
    signing: { storePassword: 'sp', keyAlias: 'ka', keyPassword: 'kp' },
    keystore: '/k.jks',
  });
  assert.ok(props.includes('-PPATCH_TV_VERSION_CODE=10102371'));
  assert.ok(props.includes('-PPATCH_TV_STORE_FILE=/k.jks'));
  assert.ok(props.includes('-PPATCH_TV_KEY_ALIAS=ka'));
});
