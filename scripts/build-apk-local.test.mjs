import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import {
  APK_OUTPUT,
  boxBuildCommand,
  gradleArgs,
  gradleEnv,
  parseArgs,
} from './build-apk-local.mjs';

const info = { version: '1.1.9999', gitSha: 'test', builtAt: '2026-12-16T00:00:00Z' };

test('the phone app is built to the output path the release collects', () => {
  assert.equal(
    APK_OUTPUT,
    'apps/mobile/android/app/build/outputs/apk/release/app-release.apk',
  );
  assert.equal(gradleArgs({ box: false })[0], 'assembleRelease');
  assert.ok(gradleArgs({ box: true }).includes('--no-daemon'));
});

test('the lint an APK build leaves out is run by the job every release waits for', () => {
  const args = gradleArgs({ box: false });
  const workflow = readFileSync(new URL('../.github/workflows/test.yml', import.meta.url), 'utf8');
  const lint = ':app:lintVitalRelease';
  assert.equal(args[args.indexOf(lint) - 1], '-x');
  assert.match(workflow, new RegExp(`[^x] ${lint}\\s`), lint);
});

test('the stamps are required', () => {
  assert.throws(() => parseArgs([]), /--version, --sha, --built-at/);
  assert.deepEqual(parseArgs(['--version', 'v', '--sha', 's', '--built-at', 'b']), {
    version: 'v',
    gitSha: 's',
    builtAt: 'b',
  });
});

test('a capped box build runs the script in the box', () => {
  const { args } = boxBuildCommand({
    node: 'node',
    script: 's.mjs',
    info,
    unit: 'u',
    baseGradleOpts: '',
  });
  assert.deepEqual(args.slice(-1), ['--box']);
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
