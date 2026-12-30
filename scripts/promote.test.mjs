import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkMacApp, STABLE_ALIASES, stableAliases } from './promote.mjs';

test('a build whose own Mac app has not landed is not promoted', () => {
  checkMacApp('1.1.42', { version: '1.1.40', release: '1.1.42' });
  assert.throws(() => checkMacApp('1.1.42', { release: '1.1.41' }), /wait for mac-app\.yml/);
});

const release = [
  'Patch-1.1.40-arm64-mac.zip',
  'Patch-1.1.40-arm64-mac.zip.blockmap',
  'Patch-1.1.42-arm64.dmg',
  'Patch-1.1.42-x86_64.AppImage',
  'Patch-1.1.42-amd64.deb',
  'latest-mac.yml',
  'latest-linux.yml',
  'patch-1.1.42.apk',
  'install.sh',
  'patch-server.tar.gz',
];

test('a stable release carries every download under its fixed name', () => {
  assert.deepEqual(stableAliases(release), [
    { from: 'Patch-1.1.40-arm64-mac.zip', to: 'Patch-mac-arm64.zip' },
    { from: 'Patch-1.1.42-x86_64.AppImage', to: 'Patch-linux-x86_64.AppImage' },
    { from: 'patch-1.1.42.apk', to: 'Patch-android.apk' },
    { from: 'install.sh', to: 'install.sh' },
    { from: 'Patch-1.1.42-amd64.deb', to: 'Patch-linux-amd64.deb' },
    { from: 'Patch-1.1.42-arm64.dmg', to: 'Patch-mac-arm64.dmg' },
  ]);
});

test('a release missing a download the website links to is not promoted', () => {
  assert.throws(
    () => stableAliases(release.filter((n) => !n.endsWith('.AppImage'))),
    /Patch-linux-x86_64\.AppImage/,
  );
  assert.throws(() => stableAliases(release.filter((n) => n !== 'install.sh')), /install\.sh/);
});

test('the .deb is optional too: the first release after it was added may have none', () => {
  assert.equal(
    stableAliases(release.filter((n) => !n.endsWith('.deb'))).some((a) => a.to.endsWith('.deb')),
    false,
  );
});

test('the disk image is optional, and two candidates for one name are refused', () => {
  assert.equal(
    stableAliases(release.filter((n) => !n.endsWith('.dmg'))).some((a) => a.to.endsWith('.dmg')),
    false,
  );
  assert.throws(() => stableAliases([...release, 'patch-1.1.41.apk']), /more than one/);
});

test('promoting an already-promoted file set does not alias the aliases', () => {
  const again = [
    ...release,
    'Patch-mac-arm64.zip',
    'Patch-linux-x86_64.AppImage',
    'Patch-linux-amd64.deb',
    'Patch-android.apk',
  ];
  assert.deepEqual(
    stableAliases(again).map((a) => a.from),
    stableAliases(release).map((a) => a.from),
  );
});

test('the copies promote adds are exactly the names a server skips as unsigned aliases', () => {
  // release.json names the dev release's files; a server refuses any other file it would
  // mirror, so each copy made here has to be one it leaves on the release.
  const mirror = readFileSync(
    new URL('../packages/server/src/release-mirror.ts', import.meta.url),
    'utf8',
  );
  const skipped = /STABLE_ALIAS_ASSETS = new Set\(\[([^\]]+)\]/.exec(mirror)[1].match(/'[^']+'/g);
  assert.deepEqual(
    skipped.map((n) => n.slice(1, -1)).sort(),
    STABLE_ALIASES.filter(({ alias, from }) => !from.test(alias))
      .map((a) => a.alias)
      .sort(),
  );
});
