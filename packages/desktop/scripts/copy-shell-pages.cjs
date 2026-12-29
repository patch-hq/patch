// The pages the shell shows without a server: the first run, and the window an update
// shows while the app is swapped. They ride in dist/ beside main.js (electron-builder
// packs dist/**) and paint before the app exists, so the generated palette is inlined
// where each page marks it.
const { copyFileSync, readFileSync, writeFileSync } = require('node:fs');
const { basename, join } = require('node:path');

const root = join(__dirname, '..');
const MARKER = '/* @palette */';

const palette = readFileSync(join(root, 'src/setup/palette.generated.css'), 'utf8');
for (const page of ['src/setup/setup.html', 'src/update-window/update-window.html']) {
  const html = readFileSync(join(root, page), 'utf8');
  if (!html.includes(MARKER)) throw new Error(`${page} lost its ${MARKER} marker`);
  writeFileSync(join(root, 'dist', basename(page)), html.replace(MARKER, palette));
}

for (const file of [
  'src/setup/fraunces.woff2',
  'src/setup/figtree.woff2',
  'src/update-window/window.js',
]) {
  copyFileSync(join(root, file), join(root, 'dist', basename(file)));
}
