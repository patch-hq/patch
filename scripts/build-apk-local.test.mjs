import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  APK_OUTPUT,
  apkOutput,
  boxBuildCommand,
  gradleArgs,
  gradleEnv,
  TEST_LINKS_VALUE,
  testLinksMismatch,
  parseArgs,
  parseFlavors,
} from './build-apk-local.mjs';

const info = { version: '1.1.9999', gitSha: 'test', builtAt: '2026-12-16T00:00:00Z' };

test('the phone app is the default flavour, and its output path is the one it is built to', () => {
  assert.deepEqual(parseFlavors(['--version', 'v']), ['main']);
  assert.equal(APK_OUTPUT, apkOutput('main'));
  assert.equal(
    apkOutput('main'),
    'apps/mobile/android/app/build/outputs/apk/patch/release/app-patch-release.apk',
  );
});

test('Patch Voice builds its own gradle task to its own output', () => {
  assert.deepEqual(parseFlavors(['--flavor', 'voice']), ['voice']);
  assert.equal(
    apkOutput('voice'),
    'apps/mobile/android/app/build/outputs/apk/voice/release/app-voice-release.apk',
  );
  assert.equal(gradleArgs({ box: false, flavors: ['voice'] })[0], 'assembleVoiceRelease');
  assert.equal(gradleArgs({ box: false })[0], 'assemblePatchRelease');
  assert.ok(gradleArgs({ box: true, flavors: ['voice'] }).includes('--no-daemon'));
});

test('both apps are built by one gradle run', () => {
  const flavors = parseFlavors(['--flavor', 'main,voice']);
  assert.deepEqual(gradleArgs({ box: false, flavors }).slice(0, 2), [
    'assemblePatchRelease',
    'assembleVoiceRelease',
  ]);
});

test('an unknown flavour is refused, not built as something else', () => {
  assert.throws(() => parseFlavors(['--flavor', 'main,tv']), /main and voice/);
  assert.throws(() => parseFlavors(['--flavor']), /main and voice/);
  assert.throws(() => apkOutput('tv'), /unknown flavor/);
  assert.throws(() => gradleArgs({ box: false, flavors: ['tv'] }), /unknown flavor/);
});

test('the stamps are still required whatever the flavour', () => {
  assert.throws(() => parseArgs(['--flavor', 'voice']), /--version, --sha, --built-at/);
  assert.deepEqual(
    parseArgs(['--version', 'v', '--sha', 's', '--built-at', 'b', '--flavor', 'voice']),
    {
      version: 'v',
      gitSha: 's',
      builtAt: 'b',
    },
  );
});

test('a capped box build carries the flavour to the script it runs', () => {
  const { args } = boxBuildCommand({
    node: 'node',
    script: 's.mjs',
    info,
    unit: 'u',
    baseGradleOpts: '',
    flavors: ['main', 'voice'],
  });
  assert.deepEqual(args.slice(args.indexOf('--flavor')), ['--flavor', 'main,voice', '--box']);
});

test('the phone APK gets a versionCode that rises with the build, so an older one cannot install over it', () => {
  const codeFor = (version) =>
    Number(
      gradleEnv({
        base: {},
        info: { version, gitSha: 'abc', builtAt: 't' },
        signing: {},
        home: '/h',
        platform: 'linux',
      }).ORG_GRADLE_PROJECT_PATCH_VERSION_CODE,
    );
  assert.ok(codeFor('0.1.2372') > codeFor('0.1.2371'));
  assert.ok(codeFor('0.1.2371') > 1, 'above every APK published so far');
  const gradle = readFileSync('apps/mobile/android/app/build.gradle', 'utf8');
  assert.match(gradle, /versionCode\(\(findProperty\('PATCH_VERSION_CODE'\)/);
});

test('a release without its signing properties is signed with nothing and fails, not built unsigned', () => {
  const gradle = readFileSync('apps/mobile/android/app/build.gradle', 'utf8');
  for (const name of ['STORE_PASSWORD', 'KEY_ALIAS', 'KEY_PASSWORD']) {
    assert.ok(gradle.includes(`findProperty('PATCH_RELEASE_${name}') ?: ''\n`), name);
  }
});

test('only a --test-links build takes a patch://pair link, whatever the caller has in its environment', () => {
  const env = (testLinks) =>
    gradleEnv({
      base: { EXPO_PUBLIC_PATCH_TEST_LINKS: 'on' },
      info: { version: '0.1.1', gitSha: 'abc', builtAt: 't' },
      signing: {},
      home: '/h',
      platform: 'linux',
      testLinks,
    }).EXPO_PUBLIC_PATCH_TEST_LINKS;
  assert.equal(env(undefined), '');
  assert.equal(env(true), TEST_LINKS_VALUE);
});

test('a release reusing a test build’s bundle is refused, and so is the reverse', () => {
  const testBundle = `…${TEST_LINKS_VALUE}…`;
  assert.match(testLinksMismatch(testBundle, false), /release bundle takes test pairing links/);
  assert.match(testLinksMismatch('…', true), /does not carry it/);
  assert.equal(testLinksMismatch(testBundle, true), null);
  assert.equal(testLinksMismatch('…', false), null);
});
