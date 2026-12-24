// What the packaged app must be, checked at build time (spec/11 § Desktop app
// hardening). A build on an Electron major that no longer gets security fixes, or
// with a fuse the other way round, stops here rather than shipping.
//
// The fuses are what stop another program running its own code as Patch, and so
// with the microphone, camera and Accessibility permissions a person gave Patch.

const { readFileSync } = require('node:fs');
const { execFileSync, spawnSync } = require('node:child_process');
const path = require('node:path');

/** Electron supports the latest three stable majors. */
const SUPPORTED_MAJORS = 3;

/** Fuse name (@electron/fuses FuseV1Options) → whether it must be on. */
const FUSES = {
  RunAsNode: false,
  EnableNodeOptionsEnvironmentVariable: false,
  EnableNodeCliInspectArguments: false,
  EnableEmbeddedAsarIntegrityValidation: true,
  OnlyLoadAppFromAsar: true,
};

const major = (version) => {
  const n = Number(/^(\d+)\./.exec(version)?.[1]);
  if (!Number.isInteger(n)) throw new Error(`not an Electron version: ${version}`);
  return n;
};

/** Throws unless `version` is within the supported majors counting back from `latest`. */
function checkMajor(version, latest) {
  const oldest = major(latest) - SUPPORTED_MAJORS + 1;
  if (major(version) < oldest) {
    throw new Error(
      `Electron ${version} is no longer supported: the latest is ${latest}, so the oldest supported major is ${oldest}. ` +
        'Raise the electron dependency in packages/desktop/package.json.',
    );
  }
}

/** The latest stable Electron, from the registry. No fallback: unreachable fails the build. */
async function latestElectron() {
  const url = 'https://registry.npmjs.org/electron/latest';
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`${url} answered ${res.status}`);
      return (await res.json()).version;
    } catch (err) {
      if (attempt >= 4) {
        throw new Error(`cannot tell which Electron majors are supported: ${err.message}`);
      }
      console.error(`[dist] ${url} failed (attempt ${attempt}/4): ${err.message}`);
      await new Promise((r) => setTimeout(r, 5_000 * attempt));
    }
  }
}

async function assertSupportedElectron() {
  const installed = JSON.parse(
    readFileSync(require.resolve('electron/package.json'), 'utf8'),
  ).version;
  const latest = await latestElectron();
  checkMajor(installed, latest);
  console.log(`[dist] Electron ${installed} is supported (latest ${latest})`);
}

/** @electron/fuses, with the wire's states, which its entry point does not export. */
const loadFuses = () => ({
  ...require('@electron/fuses'),
  FuseState: require('@electron/fuses/dist/constants').FuseState,
});

/** The fuses in `wire` (from getCurrentFuseWire) that are not as FUSES says, as sentences. */
function wrongFuses(wire, { FuseV1Options, FuseState }) {
  return Object.entries(FUSES)
    .filter(
      ([name, on]) => wire[FuseV1Options[name]] !== (on ? FuseState.ENABLE : FuseState.DISABLE),
    )
    .map(([name, on]) => `${name} must be ${on ? 'on' : 'off'}`);
}

/** Check the built app: `appPath` is Patch.app, or the Linux executable. */
async function assertHardened(appPath) {
  const fuses = loadFuses();
  const wrong = wrongFuses(await fuses.getCurrentFuseWire(appPath), fuses);
  if (wrong.length) throw new Error(`${appPath}: wrong Electron fuses: ${wrong.join('; ')}`);
  if (appPath.endsWith('.app')) {
    const plist = path.join(appPath, 'Contents', 'Info.plist');
    // Without the hash the integrity fuse has nothing to check the asar against.
    execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :ElectronAsarIntegrity', plist], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    const signed = spawnSync('codesign', ['-d', '--entitlements', '-', '--xml', appPath], {
      encoding: 'utf8',
    });
    if (signed.stdout.includes('com.apple.security.cs.disable-library-validation')) {
      throw new Error(`${appPath} is signed with disable-library-validation`);
    }
  }
  console.log(`[dist] fuses verified: ${appPath}`);
}

module.exports = {
  FUSES,
  checkMajor,
  loadFuses,
  wrongFuses,
  assertSupportedElectron,
  assertHardened,
};
