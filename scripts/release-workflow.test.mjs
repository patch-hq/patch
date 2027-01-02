// Run: node --test scripts/release-workflow.test.mjs
// What release.yml, mac-app.yml and ios.yml must hold for a release to be whole and for the keys to
// stay in the jobs that sign.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, createPrivateKey, generateKeyPairSync } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { throwawaySigner } from './lib/release-fixture.mjs';
import { sshSign } from './sign-release.mjs';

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
const fullTests = jobsOf(read('.github/workflows/full-tests.yml'));
const needsOf = (job) => /\n    needs:\s+\[([^\]]*)\]/.exec(job)?.[1].match(/[\w-]+/g) ?? [];
const condition = (job) =>
  /\n    if: (>-\n(?:      .*\n)+|.*\n)/.exec(jobs[job])[1].replace(/\s+/g, ' ');

test('every job that reads a secret names an environment only main may use', () => {
  const named = {};
  for (const file of readdirSync(new URL('../.github/workflows/', import.meta.url))) {
    const text = read(`.github/workflows/${file}`);
    // `inherit` would hide which job reads what.
    assert.doesNotMatch(text, /secrets: inherit/, file);
    // A step's own env, never a job's: every step of the job would read that.
    assert.doesNotMatch(text, /^ {0,8}[^ #].*\$\{\{[^}]*\bsecrets\b/m, file);
    for (const [name, job] of Object.entries(jobsOf(text)))
      if (/\$\{\{[^}]*\bsecrets\b/.test(job))
        named[`${file} ${name}`] = /\n    environment:\n      name: (.*)\n/.exec(job)?.[1];
  }
  assert.deepEqual(named, {
    'full-tests.yml relay': 'relay',
    'ios.yml testflight': 'ios',
    'mac-app.yml sign-android': 'release',
    'mac-app.yml sign': 'release',
    'mac-app.yml publish': 'release',
    'promote-voice.yml sign': 'stable',
    'promote-voice.yml publish': 'voice-publish',
    'promote.yml sign': 'stable',
    'release.yml mac-sign': 'release',
    'release.yml sign': 'release',
    // The key stays here: Voice's own repository hands over an unsigned release (sign-voice.yml).
    'sign-voice.yml sign': 'release',
    'sign-voice.yml publish': 'voice-publish',
  });
  for (const job of [jobs['mac-sign'], jobs.sign, fullTests.relay])
    assert.match(/\n    if: .*/.exec(job)[0], /github\.ref == 'refs\/heads\/main'/);
});

test('every action is pinned to a commit', () => {
  const github = new URL('../.github/', import.meta.url);
  const files = readdirSync(github, { recursive: true }).filter((f) => f.endsWith('.yml'));
  assert.ok(files.length > 10);
  for (const file of files)
    for (const [, uses] of read(`.github/${file}`).matchAll(/\buses: (.*)/g))
      assert.match(uses, /^(\.\/\.github\/\S+|[\w-]+\/\S+@[0-9a-f]{40} # v[\d.]+)$/, file);
});

test('a job that holds a key or a write token puts no value into its shell but through env', () => {
  const checked = [];
  for (const file of readdirSync(new URL('../.github/workflows/', import.meta.url)))
    for (const [name, job] of Object.entries(jobsOf(read(`.github/workflows/${file}`)))) {
      if (!/\bsecrets\.|\n      [a-z-]+: write/.test(job)) continue;
      checked.push(name);
      for (const [run] of job.matchAll(/^( +)(?:- )?run: .*(?:\n(?:\1 .*)?)*/gm))
        assert.doesNotMatch(run, /\$\{\{/, `${file} ${name}`);
    }
  for (const name of ['sign', 'publish', 'tag', 'verify']) assert.ok(checked.includes(name), name);
});

test('a job that installs packages keeps no token that can write where they could read it', () => {
  const checked = [];
  for (const file of readdirSync(new URL('../.github/workflows/', import.meta.url)))
    for (const [name, job] of Object.entries(jobsOf(read(`.github/workflows/${file}`)))) {
      if (!/\n      [a-z-]+: write/.test(job) || !/pnpm|ci-setup/.test(job)) continue;
      checked.push(name);
      assert.match(job, /\n          persist-credentials: false\n/, `${file} ${name}`);
    }
  assert.deepEqual(checked, ['verify']);
});

test('the relay is built with no secret, and deployed by a job that installs nothing', () => {
  assert.doesNotMatch(workflow, /CLOUDFLARE_/);
  for (const [name, text] of Object.entries(fullTests))
    assert.equal(/secrets\./.test(text), name === 'relay', name);
  assert.doesNotMatch(fullTests.relay, /pnpm|npm |npx |corepack|setup-node|wrangler deploy/);
  assert.deepEqual(fullTests.relay.match(/node .*/g), [
    'node scripts/deploy-relay.mjs bundle/index.js',
  ]);
  assert.doesNotMatch(read('scripts/deploy-relay.mjs'), /from '(?!node:|[.])/);
});

test('only the sign job holds the project keys, and only it and the draft uploads a write token', () => {
  for (const [name, text] of Object.entries(jobs)) {
    const holdsKeys = /secrets\.PATCH_(RELEASE|ARTIFACT|UPDATE|ANDROID)_/.test(text);
    const writes = /contents: write/.test(text);
    assert.equal(holdsKeys, name === 'sign', `${name} and the project keys`);
    assert.doesNotMatch(text, /PATCH_ANDROID_/, name);
    assert.equal(
      writes,
      ['sign', 'stage', 'stage-apps'].includes(name),
      `${name} and contents: write`,
    );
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
  }
});

test('the iOS app is built with no secret, and signed by a job that installs nothing', () => {
  const { build, testflight } = jobsOf(read('.github/workflows/ios.yml'));
  assert.match(build, /pnpm install/);
  assert.doesNotMatch(build, /\bsecrets\b|\n    environment:/);
  assert.deepEqual(needsOf(testflight), ['build']);
  assert.doesNotMatch(testflight, /pnpm|npm |npx |corepack|setup-node|node |pod /);
  assert.deepEqual(testflight.match(/bash scripts\/[\w-]+\.sh/g), ['bash scripts/mac-keychain.sh']);
});

test('the Mac app is published by one job that installs nothing, with the release key alone', () => {
  for (const [name, text] of Object.entries(macJobs)) {
    const publishes = name === 'publish';
    const writes = publishes || name === 'stage';
    assert.equal(/contents: write/.test(text), writes, `${name} and contents: write`);
    assert.equal(/secrets\.PATCH_(RELEASE|ARTIFACT|UPDATE)_/.test(text), publishes, name);
    assert.equal(/secrets\.PATCH_ANDROID_/.test(text), name === 'sign-android', name);
  }
  // The job that uploads the draft holds no key and runs nothing a build job made.
  assert.doesNotMatch(macJobs.stage, /secrets\.|environment:|pnpm|npm |corepack|setup-node|node /);
  assert.deepEqual(macJobs.stage.match(/publish-release\.sh \w+/g), ['publish-release.sh stage']);
  assert.match(macApp, /\npermissions:\n  contents: read\n/);
  assert.deepEqual(macJobs.publish.match(/secrets\.\w+/g), ['secrets.PATCH_RELEASE_SIGNING_KEY']);
  assert.doesNotMatch(macJobs.publish, /pnpm|npm |corepack|setup-node/);
  assert.deepEqual(macJobs.publish.match(/node scripts\/[\w-]+\.mjs/g), [
    'node scripts/sign-release.mjs',
  ]);
});

test('the Mac app is published only once checked, and only after its own commit was released', () => {
  assert.deepEqual(needsOf(macJobs.publish), [
    'sign',
    'linux',
    'sign-android',
    'verify',
    'released',
    'stage',
  ]);
  assert.deepEqual(needsOf(macJobs.released), ['sign']);
  assert.deepEqual(needsOf(macJobs.stage), ['sign', 'linux', 'sign-android', 'released']);
  assert.match(macJobs.stage, /\n    if: needs\.released\.outputs\.published == 'true'\n/);
  assert.match(macJobs.publish, /\n    if: needs\.released\.outputs\.published == 'true'\n/);
  // The release is checked as it is to be before any of it goes up, onto the app's own tag.
  const steps = [
    '--apps app',
    'check-release.sh assets "$VERSION"',
    '[ "$tagged" != "$SHA" ]',
    'publish-release.sh publish "$app" assets',
  ];
  const at = steps.map((x) => macJobs.publish.indexOf(x));
  assert.ok(at[0] > 0);
  assert.deepEqual(
    at,
    at.toSorted((a, b) => a - b),
  );
});

test('no workflow changes a release itself: publish-release.sh fills drafts, and nothing else does', () => {
  for (const name of ['release.yml', 'mac-app.yml', 'promote.yml', 'promote-voice.yml'])
    assert.doesNotMatch(
      read(`.github/workflows/${name}`),
      /release (?:upload|edit|delete)|gh api .*-X|--method/,
      name,
    );
});

test('the job that checks the Mac app adds its block map to what is published, and nothing else', () => {
  // By the id `sign` was given: another job can replace an artifact's name, never its id.
  assert.match(macJobs.sign, /\n      app: \$\{\{ steps\.app\.outputs\.artifact-id \}\}\n/);
  assert.match(
    macJobs.publish,
    /artifact-ids: \$\{\{ needs\.sign\.outputs\.app \}\},\$\{\{ needs\.linux\.outputs\.app \}\},\$\{\{ needs\.sign-android\.outputs\.apps \}\}\n/,
  );
  assert.match(
    macJobs.verify,
    /\n      blockmap: \$\{\{ steps\.blockmap\.outputs\.artifact-id \}\}\n/,
  );
  assert.match(
    macJobs.publish,
    /artifact-ids: \$\{\{ needs\.verify\.outputs\.blockmap \}\}\n +merge-multiple: true\n +path: blockmap\n/,
  );
  const script = /name: Add the block map\n        run: \|\n([\s\S]*?)\n      - /.exec(
    macJobs.publish,
  )[1];
  const dir = mkdtempSync(join(tmpdir(), 'patch-blockmap-'));
  const zip = 'Patch-1.1.1-arm64-mac.zip';
  const put = (folder, files) => {
    mkdirSync(join(dir, folder));
    for (const name of files) writeFileSync(join(dir, folder, name), folder);
  };
  put('app', [zip, 'latest-mac.yml', 'desktop-latest.json']);
  put('blockmap', [zip, `${zip}.blockmap`, 'latest-mac.yml', 'desktop-latest.json']);
  const { status, stderr } = spawnSync('bash', ['-c', script], { cwd: dir, encoding: 'utf8' });
  assert.equal(status, 0, stderr);
  const from = readdirSync(join(dir, 'app')).map((name) => [
    name,
    readFileSync(join(dir, 'app', name), 'utf8'),
  ]);
  rmSync(dir, { recursive: true });
  assert.deepEqual(Object.fromEntries(from), {
    [zip]: 'app',
    [`${zip}.blockmap`]: 'blockmap',
    'latest-mac.yml': 'app',
    'desktop-latest.json': 'app',
  });
});

test("the Mac app's first run passes before the app is signed", () => {
  const { build } = macJobs;
  assert.match(build, /PATCH_E2E_THIS_COMPUTER: '1'/);
  // It runs beside the upload of a copy taken before it, and the job ends with its result.
  const steps = ['cp "$REL/$DMG" "$OUT/"', 'e2e:first-run', 'name: mac-app-unsigned'];
  const at = [...steps, '[ "$(cat "$RUNNER_TEMP/first-run.status")" = 0 ]'].map((x) =>
    build.indexOf(x),
  );
  assert.ok(at[0] > 0);
  assert.deepEqual(
    at,
    at.toSorted((a, b) => a - b),
  );
  assert.deepEqual(needsOf(macJobs.sign), ['build', 'host']);
});

test('the app is built around the unsigned host, and signed only once that host is', () => {
  assert.match(macJobs.build, /name: mac-unsigned\n/);
  assert.doesNotMatch(macJobs.build, /name: mac-host\n/);
  assert.match(macJobs.sign, /name: mac-host\n/);
  assert.match(macJobs.host, /select\(\.name == "mac-sign"\)/);
  assert.ok(jobs['mac-sign']);
});

test("the Mac app is published with the scripts of the workflow's own commit, never the app's", () => {
  assert.match(
    macJobs.publish,
    /with: &publish-code\n(?: +#.*\n)*          ref: \$\{\{ github\.sha \}\}\n/,
  );
});

test('mac-app.yml runs only a commit on main', () => {
  assert.deepEqual(needsOf(macJobs.sign), ['build', 'host']);
  assert.deepEqual(needsOf(macJobs.verify), ['sign']);
  // The first step of the job the rest wait for: before any of the commit's code is fetched.
  const [first] = macJobs.build.split('\n    steps:\n')[1].split('\n      - uses:', 1);
  const script = /\n        run: \|\n([\s\S]*)$/.exec(first)[1];
  assert.match(script, /is not on main/);
  const sha = 'a'.repeat(40);
  const check = ({ run, where = 'ahead', SHA = sha }) => {
    const dir = mkdtempSync(join(tmpdir(), 'patch-commit-'));
    writeFileSync(
      join(dir, 'gh'),
      `#!/bin/sh\ncase "$2" in */actions/runs/*) echo "${run}" ;; *) echo ${where} ;; esac\n`,
    );
    chmodSync(join(dir, 'gh'), 0o755);
    const { status } = spawnSync('bash', ['-c', script], {
      env: {
        PATH: `${dir}:${process.env.PATH}`,
        HOME: process.env.HOME,
        RUN: '7',
        SHA,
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
});

test('the Mac app goes once its release is out, and not at all when that run ends without one', () => {
  const script = /id: release\n[\s\S]*?\n        run: \|\n([\s\S]*)$/.exec(macJobs.released)[1];
  /** What it says and how often it waited, when each look finds the next of `looks`. */
  const says = (...looks) => {
    const dir = mkdtempSync(join(tmpdir(), 'patch-released-'));
    mkdirSync(join(dir, 'scripts'));
    looks.forEach(([state, ...tags], i) => {
      writeFileSync(join(dir, `state-${i}`), `${state}\n`);
      writeFileSync(join(dir, `tags-${i}`), tags.map((tag) => `${tag}\n`).join(''));
    });
    writeFileSync(join(dir, 'waited'), '');
    writeFileSync(join(dir, 'said'), '');
    writeFileSync(join(dir, 'scripts/version.mjs'), "console.log('1.1.7');\n");
    writeFileSync(
      join(dir, 'scripts/gh-retry.sh'),
      'n=$(($(wc -l < waited)))\ncase "$1" in api) cat "state-$n" ;; *) cat "tags-$n" ;; esac\n',
    );
    writeFileSync(join(dir, 'sleep'), '#!/bin/sh\necho >> waited\n');
    chmodSync(join(dir, 'sleep'), 0o755);
    const { status, stderr } = spawnSync('bash', ['-c', script], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        PATH: `${dir}:${process.env.PATH}`,
        HOME: process.env.HOME,
        GITHUB_REPOSITORY: 'o/r',
        GITHUB_OUTPUT: 'said',
        RUN: '7',
      },
    });
    assert.equal(status, 0, stderr);
    const waited = readFileSync(join(dir, 'waited'), 'utf8').length;
    const said = readFileSync(join(dir, 'said'), 'utf8').trim();
    rmSync(dir, { recursive: true });
    return [said, waited];
  };
  const old = 'dev-1.1.6';
  assert.deepEqual(says(['completed', old, 'dev-1.1.7']), ['published=true', 0]);
  assert.deepEqual(says(['in_progress', old], ['in_progress', 'dev-1.1.7']), ['published=true', 1]);
  assert.deepEqual(says(['in_progress', 'dev-1.1.77'], ['completed', old]), ['', 1]);
});

test('the two workflows that publish never do so at once, and neither gives up its place', () => {
  const lock =
    /\n    concurrency:\n      group: publish\n      cancel-in-progress: false\n      queue: max\n/;
  assert.match(jobs.sign, lock);
  assert.match(macJobs.publish, lock);
  // Waiting for the release, or uploading, while holding the lock would keep it from being published.
  for (const name of ['released', 'stage']) assert.doesNotMatch(macJobs[name], /concurrency/);
  assert.doesNotMatch(macJobs.publish, /publish-release\.sh stage/);
});

test('the apps are staged with the newest release, in place of those it has', () => {
  const script =
    /name: Upload the newest release with this app[\s\S]*?\n        run: \|\n([\s\S]*)$/.exec(
      macJobs.stage,
    )[1];
  const dir = mkdtempSync(join(tmpdir(), 'patch-stage-app-'));
  const put = (path, text) => {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  const app = (version) => [
    `Patch-${version}-arm64-mac.zip`,
    `Patch-${version}-arm64.dmg`,
    `Patch-${version}-x86_64.AppImage`,
    `Patch-${version}-amd64.deb`,
    'latest-mac.yml',
  ];
  for (const name of [...app('1.1.7'), 'Patch-1.1.7-arm64-mac.zip.blockmap', 'desktop-latest.json'])
    put(`newest/${name}`, 'before');
  for (const name of ['patch-server.tar.gz', 'patch-1.1.9.apk']) put(`newest/${name}`, 'release');
  for (const name of app('1.1.8')) put(`app/${name}`, 'app');
  put('app/patch-1.1.8.apk', 'app');
  put('app/android-latest.json', '{"version":"1.1.8","file":"patch-1.1.8.apk"}');
  put('app/desktop-latest.json', '{"version":"1.1.8"}');
  put('scripts/newest-release.sh', 'echo dev-1.1.9 1.1.9\n');
  put('scripts/name-phone-apps.sh', read('scripts/name-phone-apps.sh'));
  put('scripts/gh-retry.sh', '[ "$3" = dev-1.1.9 ] && cp -R newest assets\n');
  put('scripts/publish-release.sh', 'echo "$@"\n');
  const { status, stdout, stderr } = spawnSync('bash', ['-c', script], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, GITHUB_REPOSITORY: 'o/r' },
  });
  assert.equal(status, 0, stderr);
  assert.equal(stdout, 'stage 1.1.8-mac assets\n');
  const staged = readdirSync(join(dir, 'assets')).sort();
  const phone = readFileSync(join(dir, 'assets', 'patch-1.1.9.apk'), 'utf8');
  rmSync(dir, { recursive: true });
  assert.deepEqual(
    staged,
    [
      ...app('1.1.8'),
      'android-latest.json',
      'desktop-latest.json',
      'patch-server.tar.gz',
      'patch-1.1.9.apk',
    ].sort(),
  );
  // An installed phone app looks for the release's version, whichever build it is.
  assert.equal(phone, 'app');
});

test('one Mac app is built at a time, and the next does not wait for the last to be published', () => {
  assert.doesNotMatch(macApp, /\nconcurrency:/);
  assert.match(
    macJobs.build,
    /\n    concurrency:\n      group: mac-app-build\n      cancel-in-progress: false\n    [a-z]/,
  );
  for (const name of ['sign', 'verify']) assert.doesNotMatch(macJobs[name], /concurrency/);
});

test("release.yml starts the Mac app's run from main only, and waits for none of it", () => {
  assert.deepEqual(needsOf(jobs['mac-app']), ['mac', 'host']);
  assert.match(jobs['mac-app'], /gh workflow run mac-app\.yml .*--ref main/);
  assert.ok(!needsOf(jobs.sign).some((need) => need.startsWith('mac-app')));
});

test('no workflow a release waits for can hang on a stalled checkout', () => {
  for (const name of [
    'release',
    'tag',
    'test',
    'full-tests',
    'update-proof',
    'mac-app',
    'relay-check',
  ]) {
    const text = readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), 'utf8');
    assert.match(
      text,
      /\nenv:\n  GIT_HTTP_LOW_SPEED_LIMIT: 1000\n  GIT_HTTP_LOW_SPEED_TIME: 20\n/,
      `${name}.yml`,
    );
    // A checkout that hangs is stopped and made once more, from the same action and with the
    // same settings; if that fails too, so does the job.
    const steps = text
      .split(/\n(?=      - )/)
      .filter((step) => step.startsWith('      - uses: actions/checkout@'));
    assert.ok(steps.length > 0 && steps.length % 2 === 0, `${name}.yml`);
    for (let i = 0; i < steps.length; i += 2) {
      const [first, second] = [steps[i], steps[i + 1]];
      const uses = (step) => /uses: .*/.exec(step)[0];
      const settings = (step, mark) => new RegExp(`with: \\${mark}(.*)`).exec(step)?.[1];
      assert.match(first, /\n {8}id: code\n {8}timeout-minutes: 2\n {8}continue-on-error: true/);
      assert.match(
        second,
        /\n {8}if: steps\.code\.outcome == 'failure'\n {8}timeout-minutes: 2(\n|$)/,
      );
      assert.doesNotMatch(second, /continue-on-error/);
      assert.equal(uses(second), uses(first));
      assert.equal(settings(second, '*'), settings(first, '&'));
      assert.equal(/\n {8}with:/.test(second), /\n {8}with:/.test(first));
    }
  }
});

test('the live relay is tried after every deploy, and the next tests do not wait for it', () => {
  assert.deepEqual(needsOf(fullTests['relay-check']), ['relay']);
  assert.match(
    fullTests['relay-check'],
    /gh workflow run relay-check\.yml .*--ref main -f "sha=\$GITHUB_SHA"/,
  );
  assert.doesNotMatch(fullTests['relay-check'], /run\.mjs|sleep/);
  const text = read('.github/workflows/relay-check.yml');
  assert.match(text, /test\/run\.mjs wss:\/\/relay\.patchhq\.dev/);
  assert.match(text, /cancel-in-progress: false/);
});

test('the relay is deployed when it changed since the full tests last passed, and only then', () => {
  const script = /id: changed\n[\s\S]*?\n        run: \|\n([\s\S]*?)\n      - if:/.exec(
    fullTests['relay-build'],
  )[1];
  const dir = mkdtempSync(join(tmpdir(), 'patch-relay-'));
  const git = (...args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' }).stdout.trim();
  const commit = (path, tag) => {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), tag);
    git('add', '.');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', tag);
    git('tag', tag);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q');
  mkdirSync(join(dir, 'scripts'));
  const first = commit('packages/relay/src/a.ts', 'dev-1.1.9');
  const other = commit('packages/web/a.ts', 'dev-1.1.10');
  const relay = commit('packages/relay-worker/b.ts', 'dev-1.1.11');
  const deploys = (sha, passed) => {
    writeFileSync(join(dir, 'scripts/gh-retry.sh'), `echo ${passed}\n`);
    writeFileSync(join(dir, 'out'), '');
    const { status, stderr } = spawnSync('bash', ['-c', script], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        GITHUB_SHA: sha,
        GITHUB_REPOSITORY: 'o/r',
        GITHUB_OUTPUT: join(dir, 'out'),
      },
    });
    assert.equal(status, 0, stderr);
    return readFileSync(join(dir, 'out'), 'utf8').trim().split('\n').pop();
  };
  assert.equal(deploys(other, first), 'deploy=false');
  assert.equal(deploys(relay, other), 'deploy=true');
  // A run that failed in between put nothing live.
  assert.equal(deploys(relay, first), 'deploy=true');
  assert.equal(deploys(first, ''), 'deploy=true');
  rmSync(dir, { recursive: true });
});

test('each push to main is tagged as it lands, by a job that does nothing else with its write token', () => {
  const tag = readFileSync(new URL('../.github/workflows/tag.yml', import.meta.url), 'utf8');
  assert.match(tag, /\non:\n  push:\n    branches: \[main\]\n\n/);
  assert.doesNotMatch(tag, /concurrency/);
  assert.equal(tag.match(/contents: write/g).length, 1);
  assert.deepEqual(
    new Set(tag.match(/uses: .*/g)),
    new Set(['uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4']),
  );
  assert.equal(tag.match(/\brun: /g).length, 1);
  assert.deepEqual(tag.split('- run: |\n')[1].trim().split(/\n +/), [
    'tag="refs/tags/dev-$(node scripts/version.mjs)"',
    'git push --atomic origin "$GITHUB_SHA:$tag" "$GITHUB_SHA:$tag-mac"',
  ]);
});

test("a slice's lane can only be one of the lanes, never a group a release waits in", () => {
  assert.match(
    jobsOf(read('.github/workflows/test.yml')).verify,
    /\n      group: \$\{\{ startsWith\(matrix\.slice\.lane, 'pr-tests-'\) && matrix\.slice\.lane \|\| /,
  );
});

test('a release starts from no cache a test job saved', () => {
  const restored = [...`${workflow}\n${macApp}`.matchAll(/restore-keys: (?:\|\n +)?(\S+?-)/g)].map(
    (m) => m[1],
  );
  assert.ok(restored.length > 3);
  const saved = [
    ...read('.github/workflows/test.yml').matchAll(/uses: actions\/cache@[\s\S]*?\n +key: (\S+)/g),
  ];
  assert.ok(saved.length > 0);
  for (const [, key] of saved)
    for (const prefix of restored) assert.ok(!key.startsWith(prefix), `${key} and ${prefix}`);
});

test('the tests job grants every permission a job in the workflows it calls asks for', () => {
  const granted = /\n    permissions:\n((?:      .*\n)+)/.exec(fullTests.tests)[1];
  for (const called of ['test.yml']) {
    for (const [, block] of read(`.github/workflows/${called}`).matchAll(
      /\n    permissions:\n((?:      .*\n)+)/g,
    )) {
      for (const line of block.split('\n').filter(Boolean))
        assert.ok(granted.includes(line), `${called}: ${line.trim()}`);
    }
  }
});

test('a release is published onto its own tag, never creating one', () => {
  const publish = jobs.sign.slice(jobs.sign.indexOf('- name: Publish the release'));
  assert.doesNotMatch(publish, /--target/);
  assert.match(publish, /git\/ref\/tags\/\$tag/);
  assert.match(publish, /\[ "\$tagged" != "\$GITHUB_SHA" \]/);
  const publishes = publish.indexOf('publish-release.sh publish');
  assert.ok(publishes > publish.indexOf('"$tagged" != "$GITHUB_SHA"'));
});

const promotion = jobsOf(read('.github/workflows/promote.yml'));
/** The script of a job's step, found by the step's name. */
const scriptOf = (job, name) =>
  job
    .split(`- name: ${name}\n`)[1]
    .split(/\n {6}- /)[0]
    .split(/(?:^|\n) {8}run: \|\n/)[1]
    .replace(/^ {10}/gm, '');

test('the job that holds the stable key runs nothing from the repository, and can do nothing else', () => {
  const { check, sign, publish } = promotion;
  assert.deepEqual(Object.keys(promotion), ['check', 'sign', 'publish']);
  assert.doesNotMatch(sign, /\buses:|scripts\/|\bnode |\bgit |\bcurl |github\.token/);
  assert.match(sign, /\n    permissions: \{\}\n/);
  assert.equal(sign.match(/\n {6}- /g).length, 1);
  assert.deepEqual([needsOf(sign), needsOf(publish)], [['check'], ['check', 'sign']]);
  for (const job of [check, publish]) {
    assert.doesNotMatch(job, /\bsecrets\b|environment:|pnpm|npm |corepack|setup-node/);
  }
  assert.doesNotMatch(check, /contents: write/);
  const released = publish.indexOf('gh release create');
  assert.ok(released > publish.indexOf('check-release.sh assets "$VERSION"'));
});

// macOS's own ssh-add cannot read the form the keys are kept in; the runner's can.
test(
  "a stable release carries the release key's signature and then the stable key's, and neither key is written down",
  { skip: process.platform === 'darwin' },
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'patch-stable-'));
    const pair = [0, 1].map(() => generateKeyPairSync('ed25519').privateKey);
    const [RELEASE_KEY, STABLE_KEY] = pair.map((k) => k.export({ format: 'pem', type: 'pkcs8' }));
    const manifest = '{\n  "version": "1.1.1"\n}\n';
    const { status, stderr } = spawnSync(
      'bash',
      ['-c', scriptOf(promotion.sign, 'Sign it as stable')],
      {
        cwd: dir,
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          TMPDIR: dir,
          GITHUB_OUTPUT: join(dir, 'out'),
          MANIFEST: Buffer.from(manifest).toString('base64'),
          RELEASE_KEY,
          STABLE_KEY,
        },
      },
    );
    assert.equal(status, 0, stderr);
    const [, signature] = /^signature=(.*)\n$/.exec(readFileSync(join(dir, 'out'), 'utf8'));
    const written = readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile())
      .map((f) => readFileSync(join(f.parentPath, f.name), 'utf8'));
    rmSync(dir, { recursive: true });
    assert.equal(
      Buffer.from(signature, 'base64').toString(),
      pair.map((key) => sshSign(Buffer.from(manifest), key)).join(''),
    );
    assert.ok(written.includes(manifest));
    for (const text of written) assert.doesNotMatch(text, /PRIVATE KEY/);
  },
);

test('a build is promoted only onto its own commit, and only past the release new installs get', () => {
  const built = 'a'.repeat(40);
  const allowed = ({ tagged = built, latest = 'v1.1.9' }) => {
    const dir = mkdtempSync(join(tmpdir(), 'patch-promotable-'));
    writeFileSync(join(dir, 'release.json'), JSON.stringify({ gitSha: built }));
    const script = join(dir, 'check-promotion.sh');
    copyFileSync(new URL('check-promotion.sh', import.meta.url), script);
    writeFileSync(
      join(dir, 'gh-retry.sh'),
      `case "$2" in */tags/v1.1.10) echo ${tagged} ;; */releases/latest) echo ${latest} ;; esac\n`,
    );
    const { status } = spawnSync('bash', [script, dir, '1.1.10'], {
      env: { PATH: process.env.PATH, HOME: process.env.HOME, GITHUB_REPOSITORY: 'o/r' },
    });
    rmSync(dir, { recursive: true });
    return status === 0;
  };
  assert.equal(allowed({}), true);
  assert.equal(allowed({ tagged: 'b'.repeat(40) }), false);
  assert.equal(allowed({ latest: 'v1.1.10' }), false);
  assert.equal(allowed({ latest: 'v1.1.11' }), false);
  // Asked before the approval, and again once it is given.
  const asks = 'check-promotion.sh assets "$VERSION"';
  assert.ok(promotion.check.includes(asks));
  const at = promotion.publish.indexOf(asks);
  assert.ok(at > 0 && at < promotion.publish.indexOf('gh release create'));
});

test('a build that has lost one of the files it was signed over is not promoted', () => {
  const dir = mkdtempSync(join(tmpdir(), 'patch-lost-'));
  const files = {};
  for (const name of ['install.sh', 'patch-1.1.1.apk', 'mobile-update.json'])
    files[name] = { bytes: 1, sha256: 'x' };
  writeFileSync(join(dir, 'release.json'), JSON.stringify({ files }));
  for (const name of Object.keys(files).slice(0, 2)) writeFileSync(join(dir, name), '');
  const script = new URL('promote.mjs', import.meta.url).pathname;
  for (const step of ['manifest', 'downloads']) {
    const { stderr } = spawnSync('node', [script, step, dir, '1.1.1'], { encoding: 'utf8' });
    assert.match(stderr, /the release has lost mobile-update\.json/);
  }
  rmSync(dir, { recursive: true });
});

test('the approval shows every change to the promotion since the last one the stable key signed', () => {
  const root = mkdtempSync(join(tmpdir(), 'patch-since-'));
  const signer = throwawaySigner(root);
  const repo = join(root, 'repo');
  const git = (...args) =>
    spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
      cwd: repo,
      encoding: 'utf8',
    }).stdout.trim();
  mkdirSync(join(repo, 'scripts'));
  copyFileSync(
    new URL('check-release.sh', import.meta.url),
    join(repo, 'scripts/check-release.sh'),
  );
  const commit = (line) => {
    writeFileSync(join(repo, 'scripts/promote.mjs'), `${line}\n`);
    git('add', 'release', 'scripts/promote.mjs');
    git('commit', '-qm', line);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q');
  git('remote', 'add', 'origin', '.');
  const promoted = commit('as it was promoted');
  commit('changed since');

  const latest = join(root, 'latest');
  mkdirSync(latest);
  const names = 'patch-server.tar.gz install.sh install-host.sh web-bundle.json mobile-update.json';
  const files = names.split(' ').map((n) => `    "${n}": {"bytes":1,"sha256":"x"}`);
  const manifest = `{\n  "version": "1.1.1",\n  "gitSha": "${promoted}",\n  "files": {\n${files.join(',\n')}\n  }\n}\n`;
  const page = (release) => {
    rmSync(latest, { recursive: true });
    mkdirSync(latest);
    if (release) {
      writeFileSync(join(latest, 'release.json'), manifest);
      const key = createPrivateKey(readFileSync(join(root, 'release.key')));
      writeFileSync(join(latest, 'release.json.sig'), sshSign(Buffer.from(manifest), key));
      if (release === 'stable') signer.promote(latest);
    }
    // A run made to succeed on another branch says that nothing has changed.
    writeFileSync(
      join(repo, 'scripts/gh-retry.sh'),
      `case "$1 $2" in "run list") git rev-parse HEAD ;; api*/latest) echo v1.1.1; ls "${latest}" ;;\n` +
        `"release download") rm -rf last; cp -R "${latest}" last ;; esac\n`,
    );
    writeFileSync(join(repo, 'stable.json'), manifest);
    const { status } = spawnSync(
      'bash',
      ['-c', scriptOf(promotion.check, 'Show what the approval is for')],
      {
        cwd: repo,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          VERSION: '1.1.2',
          GITHUB_REPOSITORY: 'o/r',
          GITHUB_STEP_SUMMARY: join(root, 'page'),
        },
      },
    );
    const text = status === 0 ? readFileSync(join(root, 'page'), 'utf8') : null;
    rmSync(join(root, 'page'), { force: true });
    return text;
  };
  const since = page('stable');
  const [first, dev] = [page(null), page('dev')];
  rmSync(root, { recursive: true });
  assert.match(since, /\n {4}-as it was promoted\n {4}\+changed since\n/);
  // Before the first promotion the whole of it is new.
  assert.match(first, /\n {4}\+changed since\n/);
  assert.doesNotMatch(first, /as it was promoted/);
  assert.equal(dev, null);
});

test('settings on GitHub that would give away a key fail the check, and one that cannot be read is named', () => {
  const names = ['release', 'relay', 'ios', 'stable'];
  const limited = { custom_branch_policies: true };
  const ruleset = (id, target, include, types) => ({
    id,
    target,
    enforcement: 'active',
    bypass_actors: [],
    conditions: { ref_name: { exclude: [], include } },
    rules: types.map((type) => ({ type })),
  });
  const tags = ruleset(2, 'tag', ['refs/tags/dev-*', 'refs/tags/v*'], ['deletion', 'update']);
  const kept = {
    environments: {
      environments: names.map((name) => ({ name, deployment_branch_policy: limited })),
    },
    rulesets: [{ id: 1 }, { id: 2 }],
    'rulesets/1': ruleset(1, 'branch', ['~DEFAULT_BRANCH'], ['deletion']),
    'rulesets/2': tags,
    'immutable-releases': { enabled: true },
    'releases/latest': { tag_name: 'v1.1.1', immutable: true },
    'environments/release/deployment-branch-policies': {
      branch_policies: [{ type: 'branch', name: 'main' }],
    },
    'environments/stable': {
      can_admins_bypass: false,
      protection_rules: [{ type: 'required_reviewers' }],
    },
    'rules/branches/main': [
      {
        type: 'required_status_checks',
        parameters: { required_status_checks: [{ context: 'tests', integration_id: 15368 }] },
      },
      { type: 'deletion' },
      { type: 'non_fast_forward' },
      { type: 'pull_request' },
    ],
    releases: [
      { draft: true, published_at: null, immutable: false },
      { draft: false, published_at: '2026-12-10T00:00:00Z', immutable: false },
      { draft: false, published_at: '2026-12-29T00:00:00Z', immutable: true },
    ],
    'actions/secrets': { secrets: [] },
    'actions/organization-secrets': { secrets: [] },
    'dependabot/secrets': { secrets: [] },
  };
  for (const name of ['relay', 'ios', 'stable'])
    kept[`environments/${name}/deployment-branch-policies`] =
      kept['environments/release/deployment-branch-policies'];
  const check = (changed, ...args) => {
    const dir = mkdtempSync(join(tmpdir(), 'patch-settings-'));
    for (const [path, answer] of Object.entries({ ...kept, ...changed }))
      if (answer) writeFileSync(join(dir, path.replaceAll('/', '_')), JSON.stringify(answer));
    writeFileSync(
      join(dir, 'gh'),
      '#!/bin/bash\npath=${2#repos/o/r/}; path=${path%%\\?*}; file="$ANSWERS/${path//\\//_}"\n' +
        '[ -e "$file" ] || { echo "gh: no (HTTP 403)" >&2; exit 1; }\njq -r "${4:-.}" "$file"\n',
    );
    chmodSync(join(dir, 'gh'), 0o755);
    const script = new URL('check-github.sh', import.meta.url).pathname;
    const { status, stdout, stderr } = spawnSync('bash', [script, ...args], {
      encoding: 'utf8',
      env: {
        PATH: `${dir}:${process.env.PATH}`,
        HOME: process.env.HOME,
        ANSWERS: dir,
        GITHUB_REPOSITORY: 'o/r',
      },
    });
    rmSync(dir, { recursive: true });
    return [status, stdout + stderr];
  };
  assert.deepEqual(check({}), [0, '']);
  const any = { branch_policies: [{ type: 'branch', name: '*' }] };
  for (const [path, answer] of [
    ['environments/release/deployment-branch-policies', any],
    ['environments/stable', { ...kept['environments/stable'], protection_rules: [] }],
    ['environments/stable', { ...kept['environments/stable'], can_admins_bypass: true }],
    ['rules/branches/main', []],
    ['rules/branches/main', kept['rules/branches/main'].slice(0, 1)],
    ['environments', { environments: [{ name: 'release', deployment_branch_policy: null }] }],
    ['rulesets', [{ id: 1 }]],
    ['rulesets/2', { ...tags, enforcement: 'disabled' }],
    ['rulesets/1', { ...kept['rulesets/1'], bypass_actors: [{ actor_id: 5 }] }],
    ['immutable-releases', { enabled: false }],
    ['releases/latest', { tag_name: 'v1.1.1', immutable: false }],
    ['dependabot/secrets', { secrets: [{ name: 'X' }] }],
    ['releases', [{ draft: false, immutable: false }]],
    ['actions/secrets', { secrets: [{ name: 'PATCH_STABLE_SIGNING_KEY' }] }],
  ])
    assert.equal(check({ [path]: answer })[0], 1, path);
  const { bypass_actors: _, ...unsaid } = tags;
  const [status, said] = check({
    'actions/secrets': null,
    'immutable-releases': null,
    'rulesets/2': unsaid,
  });
  assert.equal(status, 0);
  for (const what of [/\(actions\/secrets\)/, /releases can no longer/, /pass over the rules/])
    assert.match(said, new RegExp(`not checked, this sign-in may not read it: .*${what.source}`));
  // A promotion replaces the release new installs get, so it is told of it and not stopped by it.
  const open = { 'releases/latest': { tag_name: 'v1.1.1', immutable: false } };
  const [promoting, told] = check(open, '--replacing-latest');
  assert.equal(promoting, 0);
  assert.match(told, /v1\.1\.1, which every new install downloads, can still be changed/);
  // One that ought to be readable is never passed over.
  assert.notEqual(check({ 'rules/branches/main': null })[0], 0);
});

const workflowFiles = readdirSync(new URL('../.github/workflows/', import.meta.url));

test('the stable key is read by the two promotions alone, Patch and Patch Voice', () => {
  const readers = workflowFiles.filter((file) =>
    read(`.github/workflows/${file}`).includes('PATCH_STABLE_SIGNING_KEY'),
  );
  assert.deepEqual(readers.toSorted(), ['promote-voice.yml', 'promote.yml']);
});

test('the sign job installs nothing and runs one script', () => {
  assert.doesNotMatch(jobs.sign, /pnpm|npm |corepack|setup-node/);
  assert.deepEqual(jobs.sign.match(/node scripts\/[\w-]+\.mjs/g), [
    // Copies two files out of Patch Voice's signed release; needs no key, runs nothing of its.
    'node scripts/carry-voice.mjs',
    'node scripts/sign-release.mjs',
  ]);
});

/** Runs carry-apps.sh over a signed previous release, with `gh` reading it from a folder. */
const carryApps = ({ tamper, deb = true } = {}) => {
  const root = mkdtempSync(join(tmpdir(), 'patch-carry-'));
  const [prev, assets, bin] = ['prev', 'assets', 'bin'].map((name) => join(root, name));
  for (const dir of [prev, assets, bin, join(root, 'scripts'), join(root, 'release')])
    mkdirSync(dir);
  for (const name of [
    'carry-apps.sh',
    'check-release.sh',
    'gh-retry.sh',
    'name-phone-apps.sh',
    'newest-release.sh',
  ])
    copyFileSync(new URL(name, import.meta.url), join(root, 'scripts', name));

  const zip = 'Patch-1.1.1-arm64-mac.zip';
  const dmg = 'Patch-1.1.1-arm64.dmg';
  const image = 'Patch-1.1.1-x86_64.AppImage';
  const debName = 'Patch-1.1.1-amd64.deb';
  const contents = {
    'desktop-latest.json': JSON.stringify({ file: zip, dmg, release: '1.1.1' }),
    'desktop-linux-latest.json': JSON.stringify(
      deb ? { file: image, deb: debName } : { file: image },
    ),
    'latest-mac.yml': `path: ${zip}\n`,
    'latest-linux.yml': `path: ${image}\n`,
    'android-latest.json': '{"version":"1.1.0","file":"patch-1.1.1.apk"}',
    'tv-latest.json': '{"version":"1.1.0","file":"patch-tv-1.1.0.apk"}',
  };
  const others =
    'patch-server.tar.gz install.sh install-host.sh web-bundle.json mobile-update.json';
  for (const name of [
    zip,
    `${zip}.blockmap`,
    dmg,
    image,
    'patch-1.1.1.apk',
    'patch-tv-1.1.0.apk',
    ...(deb ? [debName] : []),
    ...others.split(' '),
  ])
    contents[name] = name;
  const files = Object.entries(contents).map(([name, body]) => {
    const sha256 = createHash('sha256').update(body).digest('hex');
    return `    "${name}": ${JSON.stringify({ bytes: body.length, sha256 })}`;
  });
  const manifest = `{\n  "version": "1.1.1",\n  "files": {\n${files.join(',\n')}\n  }\n}\n`;
  const pair = generateKeyPairSync('ed25519');
  const raw = pair.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  const publicKey = Buffer.concat([Buffer.from('\0\0\0\x0bssh-ed25519\0\0\0\x20'), raw]);
  writeFileSync(
    join(root, 'release', 'patch-release.pub'),
    `ssh-ed25519 ${publicKey.toString('base64')}\n`,
  );
  contents['release.json'] = manifest;
  contents['release.json.sig'] = sshSign(Buffer.from(manifest), pair.privateKey);
  if (tamper) contents[tamper] += ' ';
  for (const [name, body] of Object.entries(contents)) writeFileSync(join(prev, name), body);

  writeFileSync(
    join(bin, 'gh'),
    `#!/bin/bash
case "$2" in
  list) echo dev-1.1.0-mac 1.1.1 ;;
  view) ls "$PREV" ;;
  download) while [ $# -gt 0 ]; do [ "$1" = --pattern ] && cp "$PREV/$2" .; shift; done; true ;;
esac
`,
  );
  chmodSync(join(bin, 'gh'), 0o755);
  const run = spawnSync('bash', ['scripts/carry-apps.sh', 'assets', '1.1.2'], {
    cwd: root,
    encoding: 'utf8',
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      HOME: process.env.HOME,
      PREV: prev,
      GITHUB_REPOSITORY: 'o/r',
      MAC_CHANGED: 'false',
    },
  });
  const carried = Object.fromEntries(
    readdirSync(assets).map((name) => [name, readFileSync(join(assets, name), 'utf8')]),
  );
  rmSync(root, { recursive: true });
  return { ...run, carried };
};

test('an app is carried into a release only as the last release was signed over it', () => {
  const { status, stderr, carried } = carryApps();
  assert.equal(status, 0, stderr);
  assert.deepEqual(Object.keys(carried).sort(), [
    'Patch-1.1.1-amd64.deb',
    'Patch-1.1.1-arm64-mac.zip',
    'Patch-1.1.1-arm64-mac.zip.blockmap',
    'Patch-1.1.1-arm64.dmg',
    'Patch-1.1.1-x86_64.AppImage',
    'android-latest.json',
    'desktop-latest.json',
    'desktop-linux-latest.json',
    'latest-linux.yml',
    'latest-mac.yml',
    'patch-1.1.2.apk',
    'patch-tv-1.1.0.apk',
    'tv-latest.json',
  ]);
  // The phone apps are named after the release they are now in, and are still the last build.
  assert.equal(carried['patch-1.1.2.apk'], 'patch-1.1.1.apk');
  assert.deepEqual(JSON.parse(carried['android-latest.json']), {
    version: '1.1.0',
    file: 'patch-1.1.2.apk',
  });
  assert.equal(JSON.parse(carried['desktop-latest.json']).release, '1.1.2');
  // The last release came before the .deb: nothing to carry for it, and nothing fails.
  const before = carryApps({ deb: false });
  assert.equal(before.status, 0, before.stderr);
  assert.ok(!Object.keys(before.carried).some((name) => name.endsWith('.deb')));
  assert.ok('Patch-1.1.1-x86_64.AppImage' in before.carried);

  for (const [tamper, refusal] of [
    ['Patch-1.1.1-x86_64.AppImage', /AppImage is not the file release\.json was signed over/],
    ['Patch-1.1.1-amd64.deb', /deb is not the file release\.json was signed over/],
    ['Patch-1.1.1-arm64-mac.zip', /mac\.zip is not the file release\.json was signed over/],
    ['patch-1.1.1.apk', /patch-1\.1\.1\.apk is not the file release\.json was signed over/],
    ['release.json', /incorrect signature/],
  ]) {
    const run = carryApps({ tamper });
    assert.notEqual(run.status, 0, tamper);
    assert.match(run.stdout + run.stderr, refusal);
    assert.deepEqual(run.carried, {}, tamper);
  }
});

test('only signing and the draft uploads carry an app: the builds read no more of a release than what it was built from', () => {
  for (const [name, text] of Object.entries(jobs)) {
    assert.equal(/carry-apps\.sh/.test(text), ['sign', 'stage', 'stage-apps'].includes(name), name);
    for (const [line] of text.matchAll(/release download .*/g)) {
      // Patch Voice's own release, for installs from before it was a separate app (carry-voice.mjs).
      if (name === 'sign' && line.includes('--repo patch-hq/patch-voice --dir voice')) continue;
      assert.match(
        line,
        /--pattern desktop(-linux)?-latest\.json --dir "\$RUNNER_TEMP\/prev"$/,
        name,
      );
    }
  }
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
  const step = macJobs['sign-android'];
  assert.doesNotMatch(step, /pnpm|npm |corepack|setup-node|node |contents: write/);
  assert.ok(step.indexOf('apksigner" sign') < step.indexOf('verify --print-certs'));
  assert.match(step, /expected=\$\(cat release\/android-certificate\.sha256\)/);
  assert.match(step, /\[ "\$got" != "\$expected" \]/);
  // It takes each by the id its own job was given, as the jobs of the release do.
  assert.match(
    step,
    /artifact-ids: \$\{\{ needs\.android\.outputs\.artifact \}\},\$\{\{ needs\.tv\.outputs\.artifact \}\}\n/,
  );
  for (const job of ['android', 'tv']) {
    assert.match(macJobs[job], /-dname CN=build-only/);
    assert.deepEqual(needsOf(macJobs[job]), ['build']);
    assert.doesNotMatch(macJobs[job], /secrets\./);
  }
});

test('signing needs every build and the update proof', () => {
  assert.doesNotMatch(condition('sign'), /always|cancelled|failure/);
  assert.deepEqual(needsOf(jobs.sign), [
    'server',
    'proof',
    'host',
    'mac',
    'mac-sign',
    'mac-verify',
    'mobile-update',
    'stage',
  ]);
});

test('files go up before the release is signed only to a draft, by a job with no key that installs nothing', () => {
  for (const name of ['stage', 'stage-apps']) {
    assert.match(condition(name), /github\.ref == 'refs\/heads\/main'/);
    assert.doesNotMatch(jobs[name], /secrets|environment:|pnpm|npm |corepack|setup-node/);
  }
  assert.doesNotMatch(jobs.stage, /node /);
  // The apps go up while everything else is being built, and `stage` completes the same draft.
  assert.deepEqual(needsOf(jobs['stage-apps']), []);
  assert.deepEqual(jobs['stage-apps'].match(/(?:bash|node) scripts\/[^)\n]*/g), [
    'node scripts/version.mjs',
    'bash scripts/carry-apps.sh assets "$version"',
    'bash scripts/publish-release.sh stage "$version" assets',
  ]);
  assert.ok(needsOf(jobs.stage).includes('stage-apps'));
  assert.deepEqual(jobs.stage.match(/(?:bash|node) scripts\/.*/g), [
    'bash scripts/carry-apps.sh assets "$VERSION"',
    'bash scripts/publish-release.sh stage "$VERSION" assets',
  ]);
  for (const [name, text] of Object.entries(jobs))
    assert.equal(/publish-release\.sh publish/.test(text), name === 'sign', name);
});

test('a job of the release that holds a key takes each artifact by the id its own job was given', () => {
  // Another job can replace an artifact's name, never its id.
  const taken = {};
  for (const [name, text] of Object.entries(jobs)) {
    if (!/\$\{\{ secrets\./.test(text)) continue;
    taken[name] = [];
    for (const [step] of text.matchAll(
      /uses: actions\/download-artifact@[\s\S]*?(?=\n      - )/g,
    )) {
      const ids = /\n          artifact-ids: (>-\n(?: {12}.*\n)+|.*)/.exec(step);
      assert.ok(ids, `${name}: ${step}`);
      for (const [, job, output] of ids[1].matchAll(/needs\.([\w-]+)\.outputs\.([\w-]+)/g)) {
        assert.match(
          jobs[job],
          new RegExp(
            `\\n      ${output}: \\$\\{\\{ steps\\.artifact\\.outputs\\.(artifact-id|${output}) \\}\\}\\n`,
          ),
        );
        taken[name].push(output === 'artifact' ? job : `${job} ${output}`);
      }
    }
  }
  assert.deepEqual(taken, {
    'mac-sign': ['mac'],
    sign: ['server', 'host linux-x64', 'host linux-arm64', 'mobile-update', 'mac-sign'],
  });
});

test('the release files are every artifact expected, and none brings a file another made', () => {
  const script =
    /name: Gather the release files\n[\s\S]*?\n        run: \|\n([\s\S]*?)\n          # The server/.exec(
      jobs.sign,
    )[1];
  const all = 'server host-linux-x64 host-linux-arm64 mobile-update mac-host';
  const gather = ({ without, extra = [] } = {}) => {
    const dir = mkdtempSync(join(tmpdir(), 'patch-gather-'));
    for (const name of all.split(' ').filter((n) => n !== without)) {
      mkdirSync(join(dir, 'artifacts', name), { recursive: true });
      for (const file of [`${name}.bin`, ...(name === 'server' ? extra : [])])
        writeFileSync(join(dir, 'artifacts', name, file), name);
    }
    const { status, stderr } = spawnSync('bash', ['-c', script], {
      cwd: dir,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: process.env.HOME },
    });
    const files = status === 0 ? readdirSync(join(dir, 'assets')).length : undefined;
    rmSync(dir, { recursive: true });
    return { status, stderr, files };
  };
  assert.equal(gather().files, 5);
  assert.notEqual(gather({ without: 'host-linux-arm64' }).status, 0);
  const replaced = gather({ extra: ['mac-host.bin'] });
  assert.notEqual(replaced.status, 0);
  assert.match(replaced.stderr, /more than one job made mac-host\.bin/);
});

test('the update proof gates signing, and what is signed is what it ran', () => {
  assert.match(jobs.proof, /uses: \.\/\.github\/workflows\/update-proof\.yml\n/);
  // Taking the newest release of any kind, it once tried to update from one with no server in it.
  assert.match(
    read('.github/workflows/update-proof.yml'),
    /tag=\$\(bash scripts\/newest-release\.sh \|/,
  );
  assert.doesNotMatch(jobs.proof, /secrets/);
  assert.match(jobs.sign, /needs\.proof\.outputs\.tarball_sha256/);
});

test('a dev release waits for no test run, and the relay everyone uses waits for all of it', () => {
  assert.match(workflow, /\non:\n  push:\n    branches: \[main\]\n  workflow_dispatch:\n/);
  assert.doesNotMatch(workflow, /workflows\/(full-)?tests?\.yml\n/);
  assert.match(fullTests.tests, /\n    uses: \.\/\.github\/workflows\/test\.yml\n/);
  assert.doesNotMatch(fullTests.tests, /\n    with:|continue-on-error/);
  assert.deepEqual(needsOf(fullTests.relay), ['tests', 'relay-build']);
  assert.doesNotMatch(/\n    if: .*/.exec(fullTests.relay)[0], /always|cancelled|failure/);
  // Asked for by hand or by the hourly job, never by a pull request.
  assert.match(read('.github/workflows/full-tests.yml'), /\non:\n  workflow_dispatch:\n\n/);
});

test('a build is promoted only from a commit every test passed on', () => {
  const built = 'a'.repeat(40);
  const allowed = (passed) => {
    const dir = mkdtempSync(join(tmpdir(), 'patch-tested-'));
    writeFileSync(join(dir, 'release.json'), JSON.stringify({ gitSha: built }));
    copyFileSync(new URL('check-tested.sh', import.meta.url), join(dir, 'check-tested.sh'));
    writeFileSync(
      join(dir, 'gh-retry.sh'),
      `case "$2" in repos/o/r/actions/workflows/full-tests.yml/runs\\?head_sha=${built}\\&status=success\\&*) ${passed} ;; *) exit 9 ;; esac\n`,
    );
    const { status } = spawnSync('bash', [join(dir, 'check-tested.sh'), dir, '1.1.10'], {
      env: { PATH: process.env.PATH, HOME: process.env.HOME, GITHUB_REPOSITORY: 'o/r' },
    });
    rmSync(dir, { recursive: true });
    return status === 0;
  };
  assert.equal(allowed('echo 1'), true);
  assert.equal(allowed('echo 0'), false);
  assert.equal(allowed('exit 1'), false);
  const at = promotion.check.indexOf('check-tested.sh assets "$VERSION"');
  assert.ok(at > 0 && at < promotion.check.indexOf('promote.mjs manifest'));
  // The page an approver reads shows a change to what "passed" means.
  for (const file of ['scripts/check-tested.sh', 'full-tests.yml', 'workflows/test.yml'])
    assert.ok(/git diff "\$last" HEAD -- ([^)]*)/.exec(promotion.check)[1].includes(file), file);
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
    env: {
      APP: app,
      NODE: join(dir, 'node'),
      PATH: `${dir}:${process.env.PATH}`,
      HOME: process.env.HOME,
    },
    encoding: 'utf8',
  });
  rmSync(dir, { recursive: true });
  return run;
};

test('the Mac signing script loads with only the files its jobs check out', () => {
  for (const job of [jobs['mac-sign'], macJobs.sign]) {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'patch-mac-sign-')));
    for (const [, path] of /sparse-checkout: \|\n((?: {12}.*\n)+)/
      .exec(job)[1]
      .matchAll(/ \/(.*)/g))
      cpSync(new URL(`../${path}`, import.meta.url), join(dir, path), { recursive: true });
    const { stderr } = spawnSync(process.execPath, [join(dir, 'scripts/mac-sign.mjs')], {
      encoding: 'utf8',
    });
    rmSync(dir, { recursive: true });
    assert.match(stderr, /--in= and --out= are required/);
  }
});

test('the Mac job loads the Mac addons and leaves other platforms alone', () => {
  const mac = 'Mach-O 64-bit bundle arm64';
  const run = loadAddons({ 'mac.node': mac, 'linux.node': 'ELF 64-bit LSB shared object' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /loaded 1 addons/);
});

test('the Mac job fails when it finds no addon to load', () => {
  assert.notEqual(loadAddons({ 'linux.node': 'ELF 64-bit LSB shared object' }).status, 0);
});

test('every job that fetches pnpm tries again when the download drops', () => {
  const files = readdirSync(new URL('../.github/workflows/', import.meta.url)).map(
    (file) => `.github/workflows/${file}`,
  );
  let found = 0;
  for (const file of [...files, '.github/actions/ci-setup/action.yml'])
    for (const [line] of read(file).matchAll(/.*corepack enable.*/g)) {
      found += 1;
      assert.match(
        line,
        /corepack enable && \{ pnpm -v \|\| \{ sleep 5 && pnpm -v; \} \|\| /,
        file,
      );
    }
  assert.ok(found > 10);
});

test('sign-voice.yml: what is handed over by the other repository is data, and only `sign` holds the keys', () => {
  const text = read('.github/workflows/sign-voice.yml');
  const voice = jobsOf(text);
  assert.deepEqual(Object.keys(voice), ['verify', 'sign', 'publish']);
  // No secret in the job that reads the other repository's artifact.
  assert.doesNotMatch(voice.verify, /secrets\./);
  assert.doesNotMatch(voice.verify, /environment:/);
  for (const name of ['sign', 'publish'])
    assert.match(voice[name], /github\.ref == 'refs\/heads\/main'/, name);
  // Keys only in `sign`; the token that writes to Voice's repository only in `publish`, with no key.
  assert.equal(/secrets\.PATCH_(RELEASE|UPDATE|ANDROID)_/.test(voice.publish), false);
  assert.equal(/secrets\.VOICE_RELEASE_TOKEN/.test(voice.sign), false);
  assert.match(voice.publish, /secrets\.VOICE_RELEASE_TOKEN/);
  // Neither job that holds a secret installs anything or runs code that came from the other
  // repository or its artifact: the only code run is this repository's scripts, Node's own
  // modules, and the runner's own tools.
  for (const name of ['sign', 'publish']) {
    assert.doesNotMatch(voice[name], /pnpm|npm |npx |corepack|setup-node|ci-setup|yarn/, name);
    assert.doesNotMatch(voice[name], /\bnode (in|signed)\//, name);
    assert.doesNotMatch(voice[name], /\.\/in\/|bash in\/|sh in\//, name);
  }
  assert.deepEqual(voice.sign.match(/node scripts\/.*/g), [
    'node scripts/sign-voice-release.mjs in --version "$VERSION" --git-sha "$SHA" --tag "$TAG"',
  ]);
  // The artifact is taken by the id `verify` gave it; the code checked out is this repository's at the running commit.
  // Asked for by id, an artifact lands in a folder of its own name unless the folders are merged.
  assert.match(
    voice.sign,
    /artifact-ids: \$\{\{ needs\.verify\.outputs\.artifact \}\}\n +merge-multiple: true\n +path: in\n/,
  );
  assert.match(
    voice.publish,
    /artifact-ids: \$\{\{ needs\.sign\.outputs\.artifact \}\}\n +merge-multiple: true\n +path: signed\n/,
  );
  assert.match(voice.sign, /ref: \$\{\{ github\.sha \}\}/);
  // verify checks where the build came from before anything is signed.
  for (const check of [
    'release.yml',
    'compare/$sha...main',
    'gh attestation verify',
    "name='dev.patchhq.voice'",
    'versionCode',
  ])
    assert.ok(voice.verify.includes(check), check);
  // The certificate of the signed APK is held to the one installed apps have.
  assert.match(voice.sign, /release\/android-certificate\.sha256/);
});

test('release.yml carries Patch Voice for older installs without running anything from it, in the job that signs', () => {
  assert.match(jobs.sign, /node scripts\/carry-voice\.mjs assets voice --version "\$VERSION"/);
  assert.match(jobs.sign, /\/scripts\/carry-voice\.mjs/);
  assert.doesNotMatch(read('scripts/carry-voice.mjs'), /from '(?!node:|[.])/);
  assert.doesNotMatch(read('scripts/sign-voice-release.mjs'), /from '(?!node:|[.])/);
});

test('sign-voice.yml attests and verifies every file handed over, not the APK alone', () => {
  const { verify } = jobsOf(read('.github/workflows/sign-voice.yml'));
  const step = /- name: Every file handed over[\s\S]*?(?=\n      - name:)/.exec(verify)?.[0] ?? '';
  assert.match(step, /files=\(in\/\*\)/);
  assert.match(step, /for f in "\$\{files\[@\]\}"; do\n\s+gh attestation verify "\$f"/);
  for (const flag of [
    '--repo',
    '--signer-workflow',
    '--source-ref',
    '--source-digest',
    '--deny-self-hosted-runners',
  ])
    assert.ok(step.includes(flag), flag);
  assert.doesNotMatch(verify, /gh attestation verify "in\/patch-voice-app/);
});

test('release.yml checks out what carry-voice.mjs imports', () => {
  assert.match(jobs.sign, /\/scripts\/lib\/voice-release\.mjs/);
});

test('promote.yml will not make stable a Patch release that carries a Patch Voice nobody promoted', () => {
  const { check } = promotion;
  assert.match(check, /node scripts\/check-voice-carried\.mjs assets/);
  assert.match(check, /--repo patch-hq\/patch-voice --dir voice/);
  assert.ok(check.indexOf('check-voice-carried') < check.indexOf('Show what the approval is for'));
});

test('promote-voice.yml: the same approval and stable signature as Patch, with no key near the token', () => {
  const text = read('.github/workflows/promote-voice.yml');
  const voice = jobsOf(text);
  assert.deepEqual(Object.keys(voice), ['check', 'sign', 'publish']);
  assert.doesNotMatch(voice.check, /secrets\./);
  assert.match(voice.sign, /name: stable/);
  assert.match(voice.sign, /permissions: \{\}/);
  assert.match(voice.sign, /PATCH_RELEASE_SIGNING_KEY[\s\S]*PATCH_STABLE_SIGNING_KEY/);
  assert.doesNotMatch(voice.sign, /actions\/checkout|node |npm |pnpm|VOICE_RELEASE_TOKEN/);
  assert.match(voice.publish, /name: voice-publish/);
  assert.match(voice.publish, /secrets\.VOICE_RELEASE_TOKEN/);
  assert.doesNotMatch(voice.publish, /PATCH_[A-Z_]*KEY|pnpm|npm |npx |corepack|setup-node/);
  // What is checked before the approval is checked again, once signed, before anything is published.
  assert.match(voice.check, /node scripts\/promote-voice\.mjs check assets "\$VERSION"/);
  assert.match(voice.publish, /node scripts\/promote-voice\.mjs signed assets "\$VERSION"/);
  assert.match(voice.publish, /--target "\$SHA"/);
  assert.match(voice.publish, /\.immutable/);
  for (const name of ['sign', 'publish'])
    assert.doesNotMatch(
      voice[name].replace(/^\s*[A-Z_]+: \$\{\{.*$/gm, ''),
      /run: [\s\S]*\$\{\{/,
      name,
    );
  assert.doesNotMatch(read('scripts/promote-voice.mjs'), /from '(?!node:|[.])/);
  assert.doesNotMatch(read('scripts/check-voice-carried.mjs'), /from '(?!node:|[.])/);
});
