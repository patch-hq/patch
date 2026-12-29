#!/usr/bin/env node
// Package the desktop shell at the monorepo's real version.
//
// package.json stays at a placeholder version because the effective one is
// derived per-commit (scripts/version.mjs). electron-builder is therefore handed
// the version explicitly via `extraMetadata`, which is what lands in the bundle's
// Info.plist AND in latest-mac.yml — the number electron-updater compares. The old
// pinned 0.0.0 could never compare as older than anything, so the updater was
// dead-on-arrival even where it was otherwise configured.
//
// Usage: node scripts/dist.cjs [--dir | --dmg-only]
//   --dir        unpacked, no dmg/zip
//   --dmg-only   the disk image alone, for mac-sign.mjs, which makes the zip and the feed

const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { appendFileSync, cpSync, existsSync, readFileSync, rmSync } = require('node:fs');
const { assertSupportedElectron, assertHardened } = require('./electron-policy.cjs');

const DESKTOP_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(DESKTOP_DIR, '..', '..');

const version = execFileSync('node', [path.join(REPO_ROOT, 'scripts', 'version.mjs')], {
  encoding: 'utf8',
}).trim();

// What is being packaged: the Mac app on a Mac, the AppImage on Linux. Each is
// built on its own platform (the release workflow has a job for each), because
// the app carries native pieces built for it.
const PLATFORM = process.platform;
if (PLATFORM !== 'darwin' && PLATFORM !== 'linux') {
  console.error(`[dist] packaging on ${PLATFORM} is not supported (macOS and Linux only)`);
  process.exit(64);
}

const DMG_ONLY = process.argv.includes('--dmg-only');

/**
 * The .deb, which installs the polkit policy the device check needs (spec/10 § Device check).
 * Its own run, on a copy of the unpacked app and into its own folder: in the AppImage's run
 * electron-builder writes `package-type` into the unpacked app and lists the .deb in
 * latest-linux.yml, which every AppImage reads to update. Here neither the AppImage nor that
 * feed is touched. It must be built on Linux: fpm on a Mac makes an empty package.
 */
function buildDeb(release) {
  const out = path.join(release, 'deb');
  const app = path.join(out, 'app');
  rmSync(out, { recursive: true, force: true });
  cpSync(path.join(release, 'linux-unpacked'), app, { recursive: true, verbatimSymlinks: true });
  execFileSync(
    path.join(DESKTOP_DIR, 'node_modules', '.bin', 'electron-builder'),
    [
      '--linux',
      'deb',
      '--x64',
      '--prepackaged',
      app,
      '--config',
      'electron-builder.yml',
      `-c.extraMetadata.version=${version}`,
      `-c.directories.output=${path.relative(DESKTOP_DIR, out)}`,
      '--publish',
      'never',
    ],
    { cwd: DESKTOP_DIR, stdio: 'inherit', env: process.env },
  );
}

async function main() {
  // Refuse an unsupported Electron before spending the build on it.
  await assertSupportedElectron();

  // Stamp provenance first so it is inside the packaged bundle.
  execFileSync('node', [path.join(__dirname, 'write-build-info.cjs')], { stdio: 'inherit' });
  // The server release and this platform's host build ride inside the app
  // (electron-builder.yml extraResources), so "On this computer" works with nothing installed.
  execFileSync('node', [path.join(__dirname, 'stage-resources.cjs')], { stdio: 'inherit' });
  // Meeting mode's native audio helper, carried as Contents/Resources/bin/patch-audio (macOS only).
  if (PLATFORM === 'darwin') {
    execFileSync('node', [path.join(__dirname, 'build-native.cjs')], { stdio: 'inherit' });
  }

  const args = [
    ...(PLATFORM === 'darwin' ? ['--mac', ...(DMG_ONLY ? ['dmg', '--arm64'] : [])] : ['--linux']),
    '--config',
    'electron-builder.yml',
    `-c.extraMetadata.version=${version}`,
    // Build the artifacts but never upload: the release workflow publishes them.
    '--publish',
    'never',
  ];
  if (process.argv.includes('--dir')) args.push('--dir');

  console.log(
    `[dist] packaging Patch ${version} for ${PLATFORM}${process.argv.includes('--dir') ? ' (--dir)' : ''}`,
  );
  // electron-builder downloads the Electron zip from github.com, which now and then
  // answers 502. That is the network, not the build, so retry the whole packaging a
  // few times; a genuine failure still fails on the last attempt.
  const MAX_ATTEMPTS = 3;
  for (let attempt = 1; ; attempt++) {
    try {
      execFileSync(path.join(DESKTOP_DIR, 'node_modules', '.bin', 'electron-builder'), args, {
        cwd: DESKTOP_DIR,
        stdio: 'inherit',
        env: process.env,
      });
      break;
    } catch (err) {
      if (attempt >= MAX_ATTEMPTS) throw err;
      console.error(
        `[dist] electron-builder failed (attempt ${attempt}/${MAX_ATTEMPTS}); retrying in 20s`,
      );
      spawnSync('sleep', ['20']);
    }
  }

  const release = path.join(DESKTOP_DIR, 'release');
  await assertHardened(
    PLATFORM === 'darwin'
      ? path.join(release, 'mac-arm64', 'Patch.app')
      : path.join(release, 'linux-unpacked', 'patch'),
  );

  if (PLATFORM === 'linux' && !process.argv.includes('--dir')) buildDeb(release);

  // electron-updater reads this against the Darwin version (macOS 13 is Darwin 22):
  // without it a Mac on macOS 12 would replace its working app with one that cannot start.
  const feed = path.join(release, 'latest-mac.yml');
  if (PLATFORM === 'darwin' && !process.argv.includes('--dir') && !DMG_ONLY) {
    if (!readFileSync(feed, 'utf8').includes('minimumSystemVersion:')) {
      appendFileSync(feed, "minimumSystemVersion: '22.0.0'\n");
    }
  }

  // The signing gate (spec/11 § Desktop code signing). Signing is what makes the
  // shell's own update path work at all: Squirrel's designated requirement check
  // rejects an unsigned bundle, so an unsigned build is one that installs and can
  // then never update itself. A publish must refuse rather than produce it.
  //
  // A Developer ID is NOT required — any trusted code-signing identity works,
  // self-signed included. What is refused is the ABSENCE of one.
  //
  // Linux has no such gate: electron-updater replaces the AppImage file itself.
  if (PLATFORM === 'darwin' && !process.argv.includes('--skip-sign-check')) {
    // `release` is electron-builder.yml's `directories.output`. It used to be
    // dist-electron, and this gate kept the old name — so it condemned every build
    // as "nothing was built" while the bundle sat next door.
    const appPath = path.join(DESKTOP_DIR, 'release', 'mac-arm64', 'Patch.app');
    if (!existsSync(appPath)) {
      console.error(`[dist] REFUSING: no bundle at ${appPath} — nothing was built`);
      process.exit(65);
    }
    // `codesign -dv` writes its report to STDERR and exits 0, so reading only the
    // return value of execFileSync gave an empty string — and an empty string has no
    // `Authority=`, so a correctly signed bundle was condemned as unsigned.
    const probe = spawnSync('codesign', ['-dv', '--verbose=2', appPath], { encoding: 'utf8' });
    const out = `${probe.stdout ?? ''}${probe.stderr ?? ''}`;
    // An ad-hoc signature (`Signature=adhoc`) is what electron-builder produces
    // with no identity. It passes `codesign --verify` and then fails the
    // updater's requirement check — the exact "looks signed, isn't" case.
    if (/Signature=adhoc/.test(out) || !/Authority=/.test(out)) {
      console.error(
        '[dist] REFUSING to publish an unsigned bundle.\n' +
          '  The shell update path verifies the signature, so an unsigned build could install ' +
          'and then never update itself.\n' +
          '  Set CSC_NAME to a trusted code-signing identity (self-signed is fine) and rebuild.\n' +
          `  codesign said:\n${out.trim()}`,
      );
      process.exit(66);
    }
    // The app loads its own Electron framework and addons under library validation,
    // which needs a Team ID on the signature. Without one it would crash at launch.
    if (!/TeamIdentifier=(?!not set)\S+/.test(out)) {
      console.error(
        `[dist] REFUSING: the signature has no Team ID (a self-signed identity), so the app would crash at launch.\n  Sign with an Apple Developer ID.\n${out.trim()}`,
      );
      process.exit(66);
    }
    console.log(`[dist] signed: ${(/Authority=(.*)/.exec(out) ?? [])[1] ?? 'unknown identity'}`);
  }
}

main().catch((err) => {
  console.error(`[dist] ${err.message}`);
  process.exit(1);
});
