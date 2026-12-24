// Run: node --test scripts/release-workflow.test.mjs
// What release.yml must hold for a release to be whole and for the keys to stay in one job.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

test('only the sign job holds the project keys; it and the tagging gate hold a write token', () => {
  for (const [name, text] of Object.entries(jobs)) {
    const holdsKeys = /secrets\.PATCH_(RELEASE|ARTIFACT|UPDATE|ANDROID)_/.test(text);
    const writes = /contents: write/.test(text);
    assert.equal(holdsKeys, name === 'sign', `${name} and the project keys`);
    assert.equal(writes, name === 'sign' || name === 'gate', `${name} and contents: write`);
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

test('the gate job does nothing with its write token but tag the commit', () => {
  assert.deepEqual(jobs.gate.match(/uses: .*/g), ['uses: actions/checkout@v4']);
  assert.deepEqual(jobs.gate.match(/\brun: .*/g), [
    'run: git push origin "$RELEASE_SHA:refs/tags/dev-$(node scripts/version.mjs)"',
  ]);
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

test('signing needs every build and the update proof to have succeeded, but for the Mac job a rehearsal skipped', () => {
  const sign = condition('sign');
  const needs = /needs:\s+\[([^\]]*)\]/.exec(jobs.sign)[1].match(/[\w-]+/g);
  assert.deepEqual(needs, [
    'gate',
    'server',
    'proof',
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

test('the update proof gates signing, and what is signed is what it ran', () => {
  assert.match(jobs.proof, /uses: \.\/\.github\/workflows\/update-proof\.yml\n/);
  assert.doesNotMatch(jobs.proof, /secrets/);
  assert.match(jobs.sign, /needs\.proof\.outputs\.tarball_sha256/);
  assert.match(jobs.relay, /\n    needs: \[gate, proof\]\n/);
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

/** Runs the Mac check job's addon loop over fake addons; `file` and Node are stand-ins. */
const loadAddons = (addons) => {
  const dir = mkdtempSync(join(tmpdir(), 'patch-addons-'));
  const app = join(dir, 'Patch.app');
  mkdirSync(join(app, 'Contents/Resources'), { recursive: true });
  for (const [name, kind] of Object.entries(addons))
    writeFileSync(join(app, 'Contents/Resources', name), kind);
  const tool = (name, body) => {
    writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  };
  tool('file', 'cat "$2"');
  // Like dlopen: anything but a Mach-O fails.
  tool('node', 'grep -q Mach-O "$3"');
  const loop = /\n( +loaded=0\n[\s\S]*?test "\$loaded" -gt 0\n)/.exec(jobs['mac-verify'])[1];
  const run = spawnSync('bash', ['-euo', 'pipefail', '-c', loop], {
    env: { APP: app, NODE: join(dir, 'node'), PATH: `${dir}:${process.env.PATH}` },
    encoding: 'utf8',
  });
  rmSync(dir, { recursive: true });
  return run;
};

test('the Mac job loads the Mac addons and leaves other platforms alone', () => {
  const mac = 'Mach-O 64-bit bundle arm64';
  const run = loadAddons({ 'mac.node': mac, 'linux.node': 'ELF 64-bit LSB shared object' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /loaded 1 addons/);
});

test('the Mac job fails when it finds no addon to load', () => {
  assert.notEqual(loadAddons({ 'linux.node': 'ELF 64-bit LSB shared object' }).status, 0);
});
