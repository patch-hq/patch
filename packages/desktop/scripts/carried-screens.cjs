// For the smokes: a store that runs the web build in `dir`, listed as the packaging lists it.

const { createHash } = require('node:crypto');
const { mkdtempSync, readFileSync, readdirSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, relative } = require('node:path');
const { BundleStore } = require('../dist/web-bundle/store.js');

function carriedScreens(dir) {
  const files = readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile())
    .map((e) => {
      const bytes = readFileSync(join(e.parentPath, e.name));
      return {
        path: relative(dir, join(e.parentPath, e.name)),
        bytes: bytes.byteLength,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      };
    });
  const { version } = JSON.parse(readFileSync(join(dir, 'version.json'), 'utf8'));
  const listing = Buffer.from(JSON.stringify({ version, files }));
  return new BundleStore(mkdtempSync(join(tmpdir(), 'patch-smoke-store-')), { dir, listing });
}

module.exports = { carriedScreens };
