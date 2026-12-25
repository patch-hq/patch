const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { FUSES, checkMajor, loadFuses, wrongFuses } = require('./electron-policy.cjs');

const root = path.join(__dirname, '..');
const read = (file) => readFileSync(path.join(root, file), 'utf8');

test('a major outside the latest three fails the build', () => {
  assert.throws(() => checkMajor('35.7.5', '45.8.2'), /no longer supported/);
  assert.throws(() => checkMajor('42.11.18', '45.8.2'), /oldest supported major is 43/);
  checkMajor('43.0.0', '45.8.2');
  checkMajor('45.8.2', '45.8.2');
});

test('a fuse the wrong way round is named', () => {
  const fuses = loadFuses();
  const wire = {};
  for (const [name, on] of Object.entries(FUSES)) {
    wire[fuses.FuseV1Options[name]] = on ? fuses.FuseState.ENABLE : fuses.FuseState.DISABLE;
  }
  assert.deepEqual(wrongFuses(wire, fuses), []);
  wire[fuses.FuseV1Options.RunAsNode] = fuses.FuseState.ENABLE;
  assert.deepEqual(wrongFuses(wire, fuses), ['RunAsNode must be off']);
});

test('the app is packaged hardened, on a current Electron', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.ok(Number(/\d+/.exec(pkg.devDependencies.electron)[0]) >= 45);
  assert.match(read('electron-builder.yml'), /^afterPack: scripts\/after-pack\.cjs$/m);
  assert.doesNotMatch(read('build/entitlements.mac.plist'), /disable-library-validation/);
  assert.doesNotMatch(read('build/entitlements.node.plist'), /device\.|disable-library-validation/);
  assert.match(read('scripts/dist.cjs'), /await assertSupportedElectron\(\)/);
  assert.match(read('scripts/dist.cjs'), /await assertHardened\(/);
  // Nothing asks the app's binary to be a Node: the fuse refuses it.
  assert.doesNotMatch(read('src/first-run/index.ts'), /ELECTRON_RUN_AS_NODE/);
});

test('the app may use the camera for video calls: the entitlement and the reason macOS shows', () => {
  assert.match(
    read('build/entitlements.mac.plist'),
    /com\.apple\.security\.device\.camera<\/key>\s*<true\/>/,
  );
  assert.match(read('electron-builder.yml'), /NSCameraUsageDescription: .+/);
});
