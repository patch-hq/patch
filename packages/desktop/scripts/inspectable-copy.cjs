// For tests only. Playwright drives an Electron app through the Node inspector or a
// debugging port, both of which the shipped app refuses (EnableNodeCliInspectArguments
// is off, src/refused-switches.ts). This makes a throwaway copy of the built app with
// that one fuse on, signed ad hoc on a Mac; every other fuse stays as shipped, and the
// built app is not touched. Start the copy with --inspect=0 to use a debugging port.
//
//   node scripts/inspectable-copy.cjs <…/Patch.app/Contents/MacOS/Patch | Patch.AppImage>
//       prints the path of the copy's executable

const { cpSync, mkdtempSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const { tmpdir } = require('node:os');
const path = require('node:path');

/** Returns the executable inside the copy of the app `executable` belongs to. */
async function inspectableCopy(executable) {
  const { flipFuses, FuseVersion, FuseV1Options } = await import('@electron/fuses');
  const fuses = { version: FuseVersion.V1, [FuseV1Options.EnableNodeCliInspectArguments]: true };
  const into = mkdtempSync(path.join(tmpdir(), 'patch-inspectable-'));
  if (executable.endsWith('.AppImage')) {
    execFileSync(path.resolve(executable), ['--appimage-extract'], { cwd: into, stdio: 'ignore' });
    const copy = path.join(into, 'squashfs-root', 'patch');
    await flipFuses(copy, fuses);
    return copy;
  }
  const bundle = path.resolve(executable, '..', '..', '..');
  if (!bundle.endsWith('.app')) throw new Error(`not an app bundle: ${executable}`);
  const copy = path.join(into, 'Patch.app');
  cpSync(bundle, copy, { recursive: true, verbatimSymlinks: true });
  await flipFuses(copy, fuses);
  // A download's quarantine would have Gatekeeper refuse the ad hoc signature.
  execFileSync('xattr', ['-cr', copy]);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', copy]);
  return path.join(copy, 'Contents', 'MacOS', path.basename(executable));
}

module.exports = { inspectableCopy };

if (require.main === module) {
  inspectableCopy(process.argv[2]).then(console.log, (err) => {
    console.error(`[inspectable-copy] ${err.message}`);
    process.exit(1);
  });
}
