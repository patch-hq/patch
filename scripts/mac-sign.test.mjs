// Run: node --test scripts/mac-sign.test.mjs
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { appSigning, latestMacYml, signedManifest, signTargets } from './mac-sign.mjs';

test('signs inside out, and leaves each main executable to its bundle', () => {
  const app = join(mkdtempSync(join(tmpdir(), 'mac-sign-')), 'Patch.app');
  const macho = (path) => {
    mkdirSync(dirname(join(app, path)), { recursive: true });
    writeFileSync(join(app, path), Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0]));
  };
  macho('Contents/MacOS/Patch');
  macho('Contents/Resources/bin/patch-audio');
  macho('Contents/Frameworks/Helper.app/Contents/MacOS/Helper');
  macho('Contents/Frameworks/E.framework/Versions/A/Libraries/a.dylib');
  writeFileSync(join(app, 'Contents/Resources/readme'), 'text');
  symlinkSync('A', join(app, 'Contents/Frameworks/E.framework/Versions/Current'));
  const order = signTargets(app, (bundle) => (bundle === app ? 'Patch' : 'Helper')).map((p) =>
    relative(app, p),
  );
  assert.deepEqual(order, [
    'Contents/Frameworks/E.framework/Versions/A/Libraries/a.dylib',
    'Contents/Resources/bin/patch-audio',
    'Contents/Frameworks/E.framework',
    'Contents/Frameworks/Helper.app',
  ]);
});

test('the host manifest takes the signed sizes and digests', () => {
  const manifest = {
    version: '1',
    artifacts: [{ file: 'h', sha256: 'old', voice: { file: 'v', sha256: 'old' } }],
  };
  const signed = signedManifest(manifest, { h: { sha256: 'a' }, v: { sha256: 'b' } }, 'me');
  assert.deepEqual(signed.artifacts, [
    { file: 'h', sha256: 'a', voice: { file: 'v', sha256: 'b' }, codesignIdentity: 'me' },
  ]);
  assert.throws(() => signedManifest(manifest, { h: {} }, 'me'), /no signed build of v/);
});

test('the update feed names the zip first', () => {
  const yml = latestMacYml('1.2.3', [{ name: 'a.zip', sha512: 's', size: 4 }], 'now');
  assert.equal(
    yml,
    "version: 1.2.3\nfiles:\n  - url: a.zip\n    sha512: s\n    size: 4\npath: a.zip\nsha512: s\nreleaseDate: 'now'\nminimumSystemVersion: '22.0.0'\n",
  );
});

test("the server's Node is signed without the app's microphone and camera", () => {
  const node = appSigning('/x/Patch.app', '/x/Patch.app/Contents/Resources/node/bin/node');
  assert.equal(node.identifier, 'dev.patchhq.app.node');
  assert.match(node.entitlements, /entitlements\.node\.plist$/);
  const other = appSigning('/x/Patch.app', '/x/Patch.app/Contents/Resources/bin/patch-audio');
  assert.match(other.entitlements, /entitlements\.mac\.plist$/);
});
