// For tests only. Playwright drives an Electron app through the Node inspector,
// which the shipped app refuses (EnableNodeCliInspectArguments is off). This
// makes a throwaway copy of the built app with that one fuse on, signed ad hoc;
// every other fuse stays as shipped, and the built app is not touched.

const { cpSync, mkdtempSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const { tmpdir } = require('node:os');
const path = require('node:path');

/** `executable` is `…/Patch.app/Contents/MacOS/Patch`; returns the same path inside the copy. */
async function inspectableCopy(executable) {
  const { flipFuses, FuseVersion, FuseV1Options } = await import('@electron/fuses');
  const bundle = path.resolve(executable, '..', '..', '..');
  if (!bundle.endsWith('.app')) throw new Error(`not an app bundle: ${executable}`);
  const copy = path.join(mkdtempSync(path.join(tmpdir(), 'patch-inspectable-')), 'Patch.app');
  cpSync(bundle, copy, { recursive: true, verbatimSymlinks: true });
  await flipFuses(copy, {
    version: FuseVersion.V1,
    [FuseV1Options.EnableNodeCliInspectArguments]: true,
  });
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', copy]);
  return path.join(copy, 'Contents', 'MacOS', path.basename(executable));
}

module.exports = { inspectableCopy };
