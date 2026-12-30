// The .deb exists to install one polkit policy (spec/10 § Device check) and must leave the
// AppImage, its update feed and the system's own `patch` alone. Measured by building it in a
// Linux container; these keep what that showed from drifting.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (file) => readFileSync(path.join(root, file), 'utf8');
const config = read('electron-builder.yml');
const linux = config.slice(config.indexOf('\nlinux:'), config.indexOf('# Windows'));

test('the AppImage run builds the AppImage alone, so its feed and folder stay as they were', () => {
  const targets = linux.slice(linux.indexOf('  target:'), linux.indexOf('  icon:'));
  assert.match(targets, /target: AppImage/);
  assert.doesNotMatch(targets, /deb/);
  assert.match(read('scripts/dist.cjs'), /--prepackaged/);
  assert.match(read('scripts/dist.cjs'), /directories\.output=/);
});

test('the .deb puts the policy where polkit reads it, and is not named for GNU patch', () => {
  assert.match(
    linux,
    /fpm:\s+- build\/linux\/dev\.patchhq\.app\.check\.policy=\/usr\/share\/polkit-1\/actions\/dev\.patchhq\.app\.check\.policy/,
  );
  assert.match(linux, /packageName: patchhq/);
  for (const script of ['after-install.sh', 'after-remove.sh']) {
    assert.doesNotMatch(read(`build/linux/${script}`), /\/usr\/bin|update-alternatives/);
  }
});

test('the policy asks the person’s own password every time, for the app’s own action', () => {
  const policy = read('build/linux/dev.patchhq.app.check.policy');
  assert.match(policy, /<action id="dev\.patchhq\.app\.check">/);
  assert.match(policy, /<allow_any>no<\/allow_any>/);
  assert.match(policy, /<allow_inactive>no<\/allow_inactive>/);
  assert.match(policy, /<allow_active>auth_self<\/allow_active>/);
  assert.doesNotMatch(policy, /_keep/);
  assert.doesNotMatch(policy, /\$\(/);
});

test('the Mac app carries and signs the check helper beside the audio helper', () => {
  assert.match(config, /from: build\/native\/patch-check\s+to: bin\/patch-check/);
  assert.match(
    config,
    /binaries:\s+- Contents\/Resources\/bin\/patch-audio\s+- Contents\/Resources\/bin\/patch-check/,
  );
});

test('the build checks the .deb, and a release publishes it beside the AppImage and not in the feed', () => {
  const repo = path.join(root, '..', '..');
  const readRepo = (file) => readFileSync(path.join(repo, file), 'utf8');
  assert.match(readRepo('scripts/build-linux-app.sh'), /scripts\/check-deb\.sh/);
  const publish = readRepo('.github/workflows/mac-app.yml');
  assert.match(publish, /\$REL\/deb\/\$DEB/);
  assert.match(publish, /if grep -q "\$DEB" .*latest-linux\.yml/);
  assert.match(readRepo('scripts/carry-apps.sh'), /\.deb \/\/ empty/);
});
