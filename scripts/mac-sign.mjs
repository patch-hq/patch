#!/usr/bin/env node
// Sign and notarise the Mac host builds and the Mac app from unsigned builds
// (spec/11 § Release verification). It runs in the one release job that holds the
// Developer ID certificate and the Apple key, so it uses Node's own modules and
// Apple's tools only: nothing a build installed runs beside them. Entitlements,
// identifiers and the requirements installed copies check come from the
// checkout, never from what was built.
//
//   node scripts/mac-sign.mjs --in=<unsigned> --out=<release files>
//
// <unsigned>/host holds the host and voice tarballs and host-latest-darwin-arm64.json;
// <unsigned>/app, when the app was built, holds Patch.app.tar, the unsigned disk
// image and desktop-latest.json.
//
// Env: IDENTITY, APPLE_API_KEY (path), APPLE_API_KEY_ID, APPLE_API_ISSUER.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { HOST_APP_BUNDLE_ID, HOST_APP_NAME, isMachO, pack, timestampFlag } from './build-host.mjs';
import { isMain } from './lib/is-main.mjs';

const REPO_ROOT = resolve(dirname(new URL(import.meta.url).pathname), '..');
const APP_ENTITLEMENTS = join(REPO_ROOT, 'packages/desktop/build/entitlements.mac.plist');
const NODE_ENTITLEMENTS = join(REPO_ROOT, 'packages/desktop/build/entitlements.node.plist');
const HOST_ENTITLEMENTS = join(REPO_ROOT, 'packages/host/installer/host-entitlements.plist');

const run = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit' });
const read = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8' }).trim();
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const digest = (path, algorithm, encoding) =>
  createHash(algorithm).update(readFileSync(path)).digest(encoding);

/** The executable a bundle is signed through, from its Info.plist. */
const mainExecutable = (app) =>
  read('plutil', ['-extract', 'CFBundleExecutable', 'raw', join(app, 'Contents', 'Info.plist')]);

/**
 * Everything inside `root` to sign, innermost first: each Mach-O and each nested
 * bundle. A bundle's main executable is left out, since signing its bundle signs it.
 */
export function signTargets(root, executableOf = mainExecutable) {
  const found = [];
  const walk = (dir, main) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        const isApp = name.endsWith('.app');
        walk(path, isApp ? join(path, 'Contents', 'MacOS', executableOf(path)) : main);
        if (isApp || name.endsWith('.framework')) found.push(path);
      } else if (path !== main && stat.size >= 4 && isMachO(path)) {
        found.push(path);
      }
    }
  };
  walk(root, root.endsWith('.app') ? join(root, 'Contents', 'MacOS', executableOf(root)) : null);
  const depth = (path) => path.split('/').length;
  return found.sort((a, b) => depth(b) - depth(a));
}

function codesign(path, { identifier, entitlements } = {}) {
  run('codesign', [
    '--force',
    timestampFlag(process.env.IDENTITY),
    '--options',
    'runtime',
    ...(identifier ? ['--identifier', identifier] : []),
    ...(entitlements ? ['--entitlements', entitlements] : []),
    '--sign',
    process.env.IDENTITY,
    path,
  ]);
}

/**
 * What one file in the app is signed with. The Node that runs this Mac's server gets its
 * own, smaller entitlements (no microphone or camera), as after-pack.cjs signs it.
 */
export function appSigning(app, path) {
  return path === join(app, 'Contents', 'Resources', 'node', 'bin', 'node')
    ? { identifier: 'dev.patchhq.app.node', entitlements: NODE_ENTITLEMENTS }
    : { entitlements: APP_ENTITLEMENTS };
}

/**
 * Installed copies keep their updates and their macOS permissions only while new
 * code satisfies the requirement the old code was signed with.
 */
function checkRequirements(root, kind) {
  const { [kind]: paths, requirement } = json(join(REPO_ROOT, 'release/mac-requirements.json'));
  for (const [path, identifier] of Object.entries(paths)) {
    run('codesign', [
      '--verify',
      '--strict',
      `-R=${requirement.replace('%IDENTIFIER%', identifier)}`,
      join(root, path),
    ]);
  }
}

/** A host or voice tarball, signed and packed again. */
function signTarball(tarball, outDir) {
  const work = mkdtempSync(join(tmpdir(), 'patch-sign-'));
  run('tar', ['-xzf', tarball, '-C', work]);
  const name = basename(tarball, '.tar.gz');
  const root = join(work, name);
  const host = join(root, HOST_APP_NAME);
  const loose = signTargets(root).filter((path) => !path.startsWith(host));
  for (const path of loose) {
    codesign(path, { identifier: basename(path), entitlements: HOST_ENTITLEMENTS });
  }
  if (existsSync(host)) {
    codesign(join(host, 'Contents', 'MacOS', 'patch-screen'), {
      identifier: `${HOST_APP_BUNDLE_ID}.screen`,
    });
    codesign(host, { identifier: HOST_APP_BUNDLE_ID, entitlements: HOST_ENTITLEMENTS });
    checkRequirements(root, 'host');
  }
  const packed = pack(work, name);
  copyFileSync(join(work, `${name}.tar.gz`), join(outDir, `${name}.tar.gz`));
  rmSync(work, { recursive: true, force: true });
  return packed;
}

/** The host manifest with the signed tarballs' sizes and digests. */
export function signedManifest(manifest, packed, identity) {
  const signed = (entry) => {
    if (!packed[entry.file]) throw new Error(`no signed build of ${entry.file}`);
    return { ...entry, ...packed[entry.file] };
  };
  return {
    ...manifest,
    artifacts: manifest.artifacts.map((artifact) => ({
      ...signed(artifact),
      voice: signed(artifact.voice),
      codesignIdentity: identity,
    })),
  };
}

function signHost(from, out) {
  const packed = Object.fromEntries(
    readdirSync(from)
      .filter((name) => name.endsWith('.tar.gz'))
      .map((name) => [name, signTarball(join(from, name), out)]),
  );
  const manifest = signedManifest(
    json(join(from, 'host-latest-darwin-arm64.json')),
    packed,
    process.env.IDENTITY,
  );
  writeFileSync(
    join(out, 'host-latest-darwin-arm64.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  return manifest;
}

/** The feed electron-updater reads. */
export function latestMacYml(version, files, releaseDate) {
  const entries = files.map(
    (f) => `  - url: ${f.name}\n    sha512: ${f.sha512}\n    size: ${f.size}\n`,
  );
  return (
    `version: ${version}\nfiles:\n${entries.join('')}` +
    `path: ${files[0].name}\nsha512: ${files[0].sha512}\nreleaseDate: '${releaseDate}'\n` +
    // The Darwin version of macOS 13, as dist.cjs writes it: an older Mac keeps its app.
    "minimumSystemVersion: '22.0.0'\n"
  );
}

async function notarise(app) {
  const notarize = createRequire(import.meta.url)('../packages/desktop/scripts/notarize.cjs');
  await notarize({
    electronPlatformName: 'darwin',
    appOutDir: dirname(app),
    packager: { appInfo: { productFilename: basename(app, '.app') } },
  });
}

/** The unsigned disk image, keeping its window layout, with the signed app in it. */
function diskImage(unsigned, app, dmg, work) {
  const writable = join(work, 'writable.dmg');
  const mount = join(work, 'mount');
  run('hdiutil', ['convert', unsigned, '-format', 'UDRW', '-o', writable]);
  // Signatures make the app larger than the one the image was sized for.
  const megabytes = Math.ceil(statSync(writable).size / 1e6) + 200;
  run('hdiutil', ['resize', '-size', `${megabytes}m`, writable]);
  run('hdiutil', ['attach', '-nobrowse', '-mountpoint', mount, writable]);
  rmSync(join(mount, 'Patch.app'), { recursive: true });
  run('ditto', [app, join(mount, 'Patch.app')]);
  run('hdiutil', ['detach', mount]);
  run('hdiutil', ['convert', writable, '-format', 'UDZO', '-o', dmg]);
  codesign(dmg);
  const { APPLE_API_KEY, APPLE_API_KEY_ID, APPLE_API_ISSUER } = process.env;
  run('xcrun', [
    'notarytool',
    'submit',
    dmg,
    '--key',
    APPLE_API_KEY,
    '--key-id',
    APPLE_API_KEY_ID,
    '--issuer',
    APPLE_API_ISSUER,
    '--wait',
  ]);
  run('xcrun', ['stapler', 'staple', dmg]);
  run('spctl', ['-a', '-vvv', '-t', 'open', '--context', 'context:primary-signature', dmg]);
}

async function signApp(from, out, hostOut, manifest) {
  const release = json(join(from, 'desktop-latest.json'));
  for (const name of [release.file, release.dmg]) {
    if (!/^Patch-[\d.]+-arm64(-mac\.zip|\.dmg)$/.test(name)) {
      throw new Error(`desktop-latest.json names ${name}`);
    }
  }
  const work = mkdtempSync(join(tmpdir(), 'patch-sign-app-'));
  run('tar', ['-xf', join(from, 'Patch.app.tar'), '-C', work]);
  const app = join(work, 'Patch.app');

  // The host the app carries is the signed one, and sealed by the app's signature.
  const carried = join(app, 'Contents', 'Resources', 'host');
  for (const artifact of manifest.artifacts) {
    for (const { file } of [artifact, artifact.voice]) {
      copyFileSync(join(hostOut, file), join(carried, file));
    }
  }
  copyFileSync(join(hostOut, 'host-latest-darwin-arm64.json'), join(carried, 'host-latest.json'));

  for (const path of signTargets(app)) codesign(path, appSigning(app, path));
  codesign(app, { entitlements: APP_ENTITLEMENTS });
  run('codesign', ['--verify', '--deep', '--strict', app]);
  checkRequirements(app, 'app');
  await notarise(app);

  const zip = join(out, release.file);
  run('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', app, zip]);
  diskImage(join(from, release.dmg), app, join(out, release.dmg), work);
  const files = [release.file, release.dmg].map((name) => ({
    name,
    sha512: digest(join(out, name), 'sha512', 'base64'),
    size: statSync(join(out, name)).size,
  }));
  writeFileSync(
    join(out, 'latest-mac.yml'),
    latestMacYml(release.version, files, new Date().toISOString()),
  );
  writeFileSync(join(out, 'desktop-latest.json'), `${JSON.stringify(release)}\n`);
  rmSync(work, { recursive: true, force: true });
}

if (isMain(import.meta.url)) {
  const arg = (name) => {
    const value = process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
    if (!value) throw new Error(`--${name}= is required`);
    return resolve(value);
  };
  for (const name of ['IDENTITY', 'APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER']) {
    if (!process.env[name]) throw new Error(`${name} is not set`);
  }
  const from = arg('in');
  const out = arg('out');
  mkdirSync(out, { recursive: true });
  const manifest = signHost(join(from, 'host'), out);
  if (existsSync(join(from, 'app'))) await signApp(join(from, 'app'), out, out, manifest);
}
