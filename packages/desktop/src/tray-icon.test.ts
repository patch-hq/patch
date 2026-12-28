// The menu-bar icon is a macOS template image, and the phone and desktop apps
// ship one icon file.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodePng } from './tray-icon';

const DESKTOP = join(__dirname, '..');
const MOBILE = join(DESKTOP, '..', '..', 'apps', 'mobile');

for (const [file, size] of [
  ['trayIconTemplate.png', 16],
  ['trayIconTemplate@2x.png', 32],
] as const) {
  test(`menu-bar ${file} is an ${size}px gray+alpha template`, () => {
    const img = decodePng(readFileSync(join(DESKTOP, 'build', file)));
    assert.equal(img.width, size);
    assert.equal(img.height, size);
    assert.equal(img.channels, 2, 'macOS template images are grayscale+alpha');
    // Template ink must be pure black — macOS recolours by alpha only.
    for (let i = 0; i < img.width * img.height; i++) {
      assert.equal(img.data[i * 2], 0, 'gray channel must be black (0)');
    }
  });
}

test('mobile and desktop app icons are the exact same file', () => {
  const mobile = readFileSync(join(MOBILE, 'assets', 'icon.png'));
  const desktop = readFileSync(join(DESKTOP, 'build', 'icon.png'));
  assert.ok(mobile.equals(desktop), 'mobile and desktop must ship one identical app icon');
});
