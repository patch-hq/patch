// Run: node --test scripts/release-workflow.test.mjs
// What release.yml must hold for a release to be whole and for the keys to stay in one job.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const workflow = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8');

/** Each job's text, by name. */
const jobs = Object.fromEntries(
  workflow
    .slice(workflow.indexOf('\njobs:\n'))
    .split(/\n(?=  [a-z-]+:\n)/)
    .slice(1)
    .map((text) => [/^  ([a-z-]+):/.exec(text)[1], text]),
);
const condition = (job) =>
  /\n    if: (>-\n(?:      .*\n)+|.*\n)/.exec(jobs[job])[1].replace(/\s+/g, ' ');

test('only the sign job holds the project keys and a write token', () => {
  for (const [name, text] of Object.entries(jobs)) {
    const holdsKeys = /secrets\.PATCH_(RELEASE|ARTIFACT|UPDATE|ANDROID)_/.test(text);
    const writes = /contents: write/.test(text);
    assert.equal(holdsKeys, name === 'sign', `${name} and the project keys`);
    assert.equal(writes, name === 'sign', `${name} and contents: write`);
  }
  assert.match(workflow, /\npermissions:\n  contents: read\n/);
});

test('only the mac-sign job holds the Apple certificate and key', () => {
  for (const [name, text] of Object.entries(jobs)) {
    assert.equal(/secrets\.(PATCH_MAC|APPLE)_/.test(text), name === 'mac-sign', name);
  }
  const job = jobs['mac-sign'];
  assert.doesNotMatch(job, /pnpm|npm |corepack|setup-node/);
  assert.deepEqual(job.match(/node scripts\/[\w-]+\.mjs/g), ['node scripts/mac-sign.mjs']);
  for (const uses of job.match(/uses: .*/g)) assert.match(uses, /@[0-9a-f]{40} /);
});

test('the sign job installs nothing and runs one script', () => {
  assert.doesNotMatch(jobs.sign, /pnpm|npm |corepack|setup-node/);
  assert.deepEqual(jobs.sign.match(/node scripts\/[\w-]+\.mjs/g), [
    'node scripts/sign-release.mjs',
  ]);
  for (const uses of jobs.sign.match(/uses: .*/g)) assert.match(uses, /@[0-9a-f]{40} /);
});

test('an app is published only under the certificate installed apps have', () => {
  const step = jobs.sign.slice(jobs.sign.indexOf('- name: Sign the Android apps'));
  assert.ok(step.indexOf('apksigner" sign') < step.indexOf('verify --print-certs'));
  assert.match(step, /expected=\$\(cat release\/android-certificate\.sha256\)/);
  assert.match(step, /\[ "\$got" != "\$expected" \]/);
  assert.ok(
    jobs.sign.indexOf('- name: Sign the Android apps') <
      jobs.sign.indexOf('- name: Sign the release'),
  );
  for (const job of ['android', 'tv']) assert.match(jobs[job], /-dname CN=build-only/);
});

test('the Mac job is skipped only by a rehearsal that asks for it', () => {
  assert.equal(
    condition('mac'),
    "github.repository == 'patch-hq/patch' && !(inputs.rehearsal && inputs.without_mac) ",
  );
});

test('signing needs every build to have succeeded, but for the Mac job a rehearsal skipped', () => {
  const sign = condition('sign');
  const needs = /needs:\s+\[(.*)\]/.exec(jobs.sign)[1].split(', ');
  assert.deepEqual(needs, [
    'gate',
    'server',
    'host',
    'mac',
    'mac-sign',
    'mac-verify',
    'linux-desktop',
    'android',
    'tv',
    'mobile-update',
  ]);
  for (const need of needs.filter((n) => !n.startsWith('mac'))) {
    assert.ok(sign.includes(`needs.${need}.result == 'success'`), need);
  }
  assert.ok(
    sign.includes(
      "((needs.mac.result == 'success' && needs.mac-sign.result == 'success' && needs.mac-verify.result == 'success') || (inputs.rehearsal && inputs.without_mac && needs.mac.result == 'skipped'))",
    ),
  );
  assert.equal(sign.match(/skipped/g).length, 1);
});

test('a rehearsal publishes nothing and signs under its own namespace', () => {
  const publish = jobs.sign.slice(jobs.sign.indexOf('- name: Publish the release'));
  assert.match(
    publish,
    /^- name: Publish the release\n        if: \$\{\{ !inputs\.rehearsal \}\}\n/,
  );
  assert.equal(jobs.sign.match(/gh release create/g).length, 1);
  assert.ok(
    jobs.sign.indexOf('gh release create') > jobs.sign.indexOf('- name: Publish the release'),
  );
  assert.match(jobs.sign, /inputs\.rehearsal && 'patch-release-rehearsal' \|\| 'patch-release'/);
  assert.match(jobs.sign, /inputs\.rehearsal && '--rehearsal' \|\| ''/);
  assert.match(condition('relay'), /!inputs\.rehearsal/);
});

test('a rehearsal never queues with releases', () => {
  const group = /\nconcurrency:\n  group: >-\n((?:    .*\n)+)/.exec(workflow)[1];
  assert.match(
    group,
    /^ +\$\{\{ inputs\.rehearsal && format\('rehearsal-\{0\}', github\.ref\) \|\|/,
  );
});
