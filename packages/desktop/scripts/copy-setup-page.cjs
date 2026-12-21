// The first-run page is a static file the shell loads straight off disk; it rides
// in dist/ beside main.js (electron-builder packs dist/**). It paints before the
// app exists, so the generated palette is inlined where the page marks it.
const { copyFileSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const root = join(__dirname, '..');
const MARKER = '/* @palette */';

const page = readFileSync(join(root, 'src/setup/setup.html'), 'utf8');
if (!page.includes(MARKER)) throw new Error(`setup.html lost its ${MARKER} marker`);
const palette = readFileSync(join(root, 'src/setup/palette.generated.css'), 'utf8');
writeFileSync(join(root, 'dist/setup.html'), page.replace(MARKER, palette));

for (const f of ['fraunces.woff2', 'figtree.woff2']) {
  copyFileSync(join(root, 'src/setup', f), join(root, 'dist', f));
}
