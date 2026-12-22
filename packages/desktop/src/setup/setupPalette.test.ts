// The first-run page paints before the app exists, so its colours are the
// generated palette inlined at build time (scripts/copy-setup-page.cjs). Every
// colour the page reads must come from that palette.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const dir = join(__dirname, '..', '..', 'src', 'setup');
const page = readFileSync(join(dir, 'setup.html'), 'utf8');
const palette = readFileSync(join(dir, 'palette.generated.css'), 'utf8');

test('the page marks where the palette is inlined, once', () => {
  assert.equal(page.split('/* @palette */').length, 2);
});

test('every custom property the page reads is in the palette', () => {
  const defined = new Set([...palette.matchAll(/(--[\w-]+):/g)].map((m) => m[1]));
  const used = new Set([...page.matchAll(/var\((--[\w-]+)\)/g)].map((m) => m[1]));
  for (const name of used) assert.ok(defined.has(name!), `${name} is not in the palette`);
});

test('the page does not carry its own copy of a palette colour', () => {
  assert.doesNotMatch(page, /--[\w-]+:\s*#[0-9a-f]{3,8}/i);
});
