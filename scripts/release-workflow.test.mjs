// Run: node --test scripts/release-workflow.test.mjs
// What release.yml and mac-app.yml must hold for a release to be whole and for the keys to
// stay in the jobs that sign.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const workflow = read('.github/workflows/release.yml');
const macApp = read('.github/workflows/mac-app.yml');

/** Each job's text, by name. */
const jobsOf = (text) =>
  Object.fromEntries(
    text
      .slice(text.indexOf('\njobs:\n'))
      .split(/\n(?=  [a-z-]+:\n)/)
      .slice(1)
      .map((job) => [/^  ([a-z-]+):/.exec(job)[1], job]),
  );
const jobs = jobsOf(workflow);
const macJobs = jobsOf(macApp);
const needsOf = (job) => /\n    needs:\s+\[([^\]]*)\]/.exec(job)?.[1].match(/[\w-]+/g) ?? [];
const condition = (job) =>
  /\n    if: (>-\n(?:      .*\n)+|.*\n)/.exec(jobs[job])[1].replace(/\s+/g, ' ');

test('only the sign job holds the project keys and a write token', () => {
  for (const [name, text] of Object.entries(jobs)) {
    const holdsKeys = /secrets\.PATCH_(RELEASE|ARTIFACT|UPDATE|ANDROID)_/.test(text);
    const writes = /contents: write/.test(text);
    // The rehearsal grants what mac-app.yml's own jobs ask for, and runs nothing itself.
    const calls = name === 'mac-app-rehearsal';
    assert.equal(holdsKeys, name === 'sign', `${name} and the project keys`);
    assert.equal(writes, name === 'sign' || calls, `${name} and contents: write`);
  }
  assert.match(workflow, /\npermissions:\n  contents: read\n/);
});

test('only the two Mac signing jobs hold the Apple certificate, and they install nothing', () => {
  for (const [name, text] of Object.entries(jobs))
    assert.equal(/secrets\.(PATCH_MAC|APPLE)_/.test(text), name === 'mac-sign', name);
  for (const [name, text] of Object.entries(macJobs))
    assert.equal(/secrets\.(PATCH_MAC|APPLE)_/.test(text), name === 'sign', `mac-app ${name}`);
  // Only what is notarised needs Apple's key.
  assert.doesNotMatch(jobs['mac-sign'], /APPLE_/);
  for (const job of [jobs['mac-sign'], macJobs.sign]) {
    assert.doesNotMatch(job, /pnpm|npm |corepack|setup-node/);
    assert.deepEqual(job.match(/node scripts\/[\w-]+\.mjs/g), ['node scripts/mac-sign.mjs']);
    assert.deepEqual(job.match(/bash scripts\/[\w-]+\.sh/g), ['bash scripts/mac-keychain.sh']);
    for (const uses of job.match(/uses: .*/g)) assert.match(uses, /@[0-9a-f]{40} /);
  }
});

test('the Mac app is published by one job that installs nothing, with the release key alone', () => {
  for (const [name, text] of Object.entries(macJobs)) {
    const publishes = name === 'publish';
    assert.equal(/contents: write/.test(text), publishes, `${name} and contents: write`);
    assert.equal(/secrets\.PATCH_(RELEASE|ARTIFACT|UPDATE|ANDROID)_/.test(text), publishes, name);
  }
  assert.match(macApp, /\npermissions:\n  contents: read\n/);
  assert.deepEqual(macJobs.publish.match(/secrets\.\w+/g), ['secrets.PATCH_RELEASE_SIGNING_KEY']);
  assert.doesNotMatch(macJobs.publish, /pnpm|npm |corepack|setup-node/);
  assert.deepEqual(macJobs.publish.match(/node scripts\/[\w-]+\.mjs/g), [
    'node scripts/sign-release.mjs',
  ]);
  for (const uses of macJobs.publish.match(/uses: .*/g)) assert.match(uses, /@[0-9a-f]{40} /);
});

test('the Mac app is published only once checked, and only after its own commit was released', () => {
  assert.deepEqual(needsOf(macJobs.publish), ['verify', 'released']);
  assert.match(
    macJobs.publish,
    /\n    if: \$\{\{ !cancelled\(\) && needs\.verify\.result == 'success' && \(inputs\.rehearsal \|\| needs\.released\.outputs\.published == 'true'\) \}\}\n/,
  );
  assert.match(
    macJobs.publish,
    /- name: Replace the release\n        if: \$\{\{ !inputs\.rehearsal \}\}\n/,
  );
  // The new release is whole and checked before the old one goes.
  const steps = [
    'check-release.sh assets "${TAG#dev-}" "$NAMESPACE"',
    '--draft',
    '.assets | length',
  ];
  const at = [...steps, '-X DELETE "$api/$old"', 'draft=false'].map((x) =>
    macJobs.publish.indexOf(x),
  );
  assert.ok(at[0] > 0);
  assert.deepEqual(
    at,
    at.toSorted((a, b) => a - b),
  );
});

test("the Mac app's first run passes before the app is signed", () => {
  const { build } = macJobs;
  assert.match(build, /PATCH_E2E_THIS_COMPUTER: '1'/);
  assert.ok(build.indexOf('name: mac-app-unsigned') < build.indexOf('e2e:first-run'));
  assert.deepEqual(needsOf(macJobs.sign), ['build']);
});

test('mac-app.yml runs only a commit on main, or the branch a rehearsal is of', () => {
  assert.deepEqual(needsOf(macJobs.build), ['commit']);
  assert.deepEqual(needsOf(macJobs.sign), ['build']);
  assert.deepEqual(needsOf(macJobs.verify), ['sign']);
  const script = /\n        run: \|\n([\s\S]*)$/.exec(macJobs.commit)[1];
  const sha = 'a'.repeat(40);
  const check = ({
    run,
    where = 'ahead',
    rehearsal = 'false',
    head = 'b'.repeat(40),
    SHA = sha,
  }) => {
    const dir = mkdtempSync(join(tmpdir(), 'patch-commit-'));
    writeFileSync(
      join(dir, 'gh'),
      `#!/bin/sh\ncase "$2" in */actions/runs/*) echo "${run}" ;; *) echo ${where} ;; esac\n`,
    );
    chmodSync(join(dir, 'gh'), 0o755);
    const { status } = spawnSync('bash', ['-c', script], {
      env: {
        PATH: `${dir}:${process.env.PATH}`,
        RUN: '7',
        SHA,
        REHEARSAL: rehearsal,
        GITHUB_SHA: head,
        GITHUB_REPOSITORY: 'o/r',
      },
    });
    rmSync(dir, { recursive: true });
    return status;
  };
  const release = `.github/workflows/release.yml ${sha}`;
  assert.equal(check({ run: release }), 0);
  assert.equal(check({ run: release, where: 'identical' }), 0);
  assert.notEqual(check({ run: release, where: 'diverged' }), 0);
  assert.notEqual(check({ run: release, where: 'behind' }), 0);
  assert.notEqual(check({ run: `.github/workflows/test.yml ${sha}` }), 0);
  assert.notEqual(check({ run: `.github/workflows/release.yml ${'c'.repeat(40)}` }), 0);
  assert.notEqual(check({ run: release, SHA: 'main' }), 0);
  assert.equal(check({ run: release, where: 'diverged', rehearsal: 'true', head: sha }), 0);
  assert.notEqual(check({ run: release, where: 'diverged', rehearsal: 'true' }), 0);
});

test('the two workflows that publish never do so at once, and neither gives up its place', () => {
  const lock =
    /\n    concurrency:\n      group: publish\$\{\{ inputs\.rehearsal && format\('-\{0\}', github\.run_id\) \|\| '' \}\}\n      cancel-in-progress: false\n/;
  assert.match(jobs.sign, lock);
  assert.match(macJobs.publish, lock);
  // Waiting for the release while holding the lock would keep it from being published.
  assert.doesNotMatch(macJobs.released, /concurrency/);
});

test("release.yml starts the Mac app's run from main only, and waits for none of it", () => {
  assert.match(condition('mac-app'), /!inputs\.rehearsal && github\.ref == 'refs\/heads\/main'/);
  assert.match(jobs['mac-app'], /gh workflow run mac-app\.yml .*--ref main/);
  assert.ok(!needsOf(jobs.sign).some((need) => need.startsWith('mac-app')));
  assert.match(condition('mac-app-rehearsal'), /inputs\.rehearsal && !inputs\.without_mac/);
});

test('each push to main is tagged as it lands, by a job that does nothing else with its write token', () => {
  const tag = readFileSync(new URL('../.github/workflows/tag.yml', import.meta.url), 'utf8');
  assert.match(tag, /\non:\n  push:\n    branches: \[main\]\n\n/);
  assert.doesNotMatch(tag, /concurrency/);
  assert.equal(tag.match(/contents: write/g).length, 1);
  assert.deepEqual(tag.match(/uses: .*/g), ['uses: actions/checkout@v4']);
  assert.deepEqual(tag.match(/\brun: .*/g), [
    'run: git push origin "$GITHUB_SHA:refs/tags/dev-$(node scripts/version.mjs)"',
  ]);
});

test('the tests job grants every permission a job in the workflows it calls asks for', () => {
  const granted = /\n    permissions:\n((?:      .*\n)+)/.exec(jobs.tests)[1];
  for (const called of ['test.yml']) {
    for (const [, block] of read(`.github/workflows/${called}`).matchAll(
      /\n    permissions:\n((?:      .*\n)+)/g,
    )) {
      for (const line of block.split('\n').filter(Boolean))
        assert.ok(granted.includes(line), `${called}: ${line.trim()}`);
    }
  }
});

test('a release is published onto its own tag, never creating one, and a refusal is not retried', () => {
  const publish = jobs.sign.slice(jobs.sign.indexOf('- name: Publish the release'));
  assert.doesNotMatch(publish, /--target/);
  assert.match(publish, /git\/ref\/tags\/\$tag/);
  assert.match(publish, /\[ "\$tagged" != "\$GITHUB_SHA" \]/);
  assert.ok(publish.indexOf('"$tagged" != "$GITHUB_SHA"') < publish.indexOf('gh release create'));
  assert.match(publish, /grep -q 'HTTP 403'[^\n]*\n[^\n]*::error::[^\n]*\n\s*exit 1/);
});

test('the sign job installs nothing and runs one script', () => {
  assert.doesNotMatch(jobs.sign, /pnpm|npm |corepack|setup-node/);
  assert.deepEqual(jobs.sign.match(/node scripts\/[\w-]+\.mjs/g), [
    'node scripts/sign-release.mjs',
  ]);
  for (const uses of jobs.sign.match(/uses: .*/g)) assert.match(uses, /@[0-9a-f]{40} /);
});

test('the signing script runs with no other file of the repository beside it', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'patch-sign-alone-')));
  try {
    const script = join(dir, 'sign-release.mjs');
    copyFileSync(new URL('./sign-release.mjs', import.meta.url), script);
    const run = spawnSync(process.execPath, [script], { encoding: 'utf8' });
    assert.match(run.stderr, /^sign-release: /);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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

test('signing needs the tests, every build and the update proof to have succeeded, but for the Mac job a rehearsal skipped', () => {
  const sign = condition('sign');
  const needs = /needs:\s+\[([^\]]*)\]/.exec(jobs.sign)[1].match(/[\w-]+/g);
  assert.deepEqual(needs, [
    'tests',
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
  assert.match(jobs.relay, /\n    needs: \[tests, proof\]\n/);
});

test("the builds start with the commit's tests, and only the Mac host is signed before they pass", () => {
  assert.match(workflow, /\non:\n  push:\n    branches: \[main\]\n  workflow_dispatch:\n/);
  assert.match(jobs.tests, /\n    uses: \.\/\.github\/workflows\/test\.yml\n/);
  for (const [name, text] of Object.entries(jobs)) {
    // The Mac host is signed while they run; nothing takes it from there but `sign` and
    // mac-app.yml, which waits for this commit's release.
    const signsOrDeploys = /\$\{\{ secrets\./.test(text) && name !== 'mac-sign';
    assert.equal(needsOf(text).includes('tests'), signsOrDeploys, `${name} and the tests`);
  }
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
  assert.match(
    workflow,
    /\nconcurrency:\n  group: \$\{\{ inputs\.rehearsal && format\('rehearsal-\{0\}', github\.ref\) \|\| 'release' \}\}\n  cancel-in-progress: false\n/,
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
  const loop = /\n( +loaded=0\n[\s\S]*?test "\$loaded" -gt 0\n)/.exec(macJobs.verify)[1];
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
