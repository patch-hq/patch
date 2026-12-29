// The pages the shell shows without a server paint before the app exists, so their
// colours are the generated palette inlined at build time
// (scripts/copy-shell-pages.cjs). Every colour they read must come from it.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const src = join(__dirname, '..', '..', 'src');
const palette = readFileSync(join(src, 'setup/palette.generated.css'), 'utf8');

for (const name of ['setup/setup.html', 'update-window/update-window.html']) {
  const page = readFileSync(join(src, name), 'utf8');

  test(`${name} marks where the palette is inlined, once`, () => {
    assert.equal(page.split('/* @palette */').length, 2);
  });

  test(`every custom property ${name} reads is in the palette`, () => {
    const defined = new Set([...palette.matchAll(/(--[\w-]+):/g)].map((m) => m[1]));
    const used = new Set([...page.matchAll(/var\((--[\w-]+)\)/g)].map((m) => m[1]));
    for (const prop of used) assert.ok(defined.has(prop!), `${prop} is not in the palette`);
  });

  test(`${name} does not carry its own copy of a palette colour`, () => {
    assert.doesNotMatch(page, /--[\w-]+:\s*#[0-9a-f]{3,8}/i);
  });
}
