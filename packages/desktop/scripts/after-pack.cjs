// electron-builder afterPack: runs on the unpacked app, before it is signed.
//
// Sets the Electron fuses (scripts/electron-policy.cjs), and on the Mac signs the
// carried Node with its own entitlements: electron-builder would give it the
// app's, microphone and camera included (electron-builder.yml signIgnore).

const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { FUSES } = require('./electron-policy.cjs');

module.exports = async function afterPack(context) {
  const { flipFuses, FuseVersion, FuseV1Options } = await import('@electron/fuses');
  const mac = context.electronPlatformName === 'darwin';
  const app = mac
    ? path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
    : path.join(context.appOutDir, context.packager.executableName);
  const config = { version: FuseVersion.V1, resetAdHocDarwinSignature: mac };
  for (const [name, on] of Object.entries(FUSES)) config[FuseV1Options[name]] = on;
  await flipFuses(app, config);

  if (!mac) return;
  // CSC_NAME names the release's identity. Without one the build is unsigned
  // (CI's first-run test, which signs the whole app ad hoc afterwards).
  const identity = process.env.CSC_NAME;
  if (!identity) return;
  execFileSync(
    'codesign',
    [
      '--force',
      '--options',
      'runtime',
      '--timestamp',
      '--identifier',
      `${context.packager.appInfo.id}.node`,
      '--entitlements',
      path.join(__dirname, '..', 'build', 'entitlements.node.plist'),
      '--sign',
      identity,
      path.join(app, 'Contents', 'Resources', 'node', 'bin', 'node'),
    ],
    { stdio: 'inherit' },
  );
};
