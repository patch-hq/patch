// The artifact being installed: what it says it is, whether it is whole, copied into
// `versions/<v>`, its runtime installed, and proved loadable by its own runtime.

import { execFile, spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { isPlainVersion } from '../update/current.js';
import { EXIT, InstallerError } from './exitCodes.js';
import { SERVICE_LABEL, type ServiceManager } from './service/index.js';

const execFileAsync = promisify(execFile);

/**
 * Symlinks under `dir` whose target does not exist. A release holding one is
 * broken: the host loads native libraries through these links.
 */
export function findDanglingSymlinks(dir: string): string[] {
  const bad: string[] = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isSymbolicLink()) {
        if (!existsSync(p)) bad.push(p);
      } else if (e.isDirectory() && lstatSync(p).isDirectory()) {
        walk(p);
      }
    }
  };
  walk(dir);
  return bad;
}

export interface BuildInfo {
  version: string;
  gitSha: string;
  builtAt: string;
  target: string;
}

/** Bundle id of the macOS host app. Also the signing identifier of its executable (build-host). */
export const HOST_APP_BUNDLE_ID = SERVICE_LABEL;

/** `<runtime>/Patch Host.app/Contents/MacOS/patch-host`: the macOS service executable. */
export function hostAppExecutable(runtimeDir: string): string {
  return join(runtimeDir, 'Patch Host.app', 'Contents', 'MacOS', 'patch-host');
}

/**
 * Install the artifact's signed `Patch Host.app` over the runtime one, whole.
 * The bundle is signed with its Info.plist sealed in (build-host); writing or
 * patching anything inside it here would break that seal, and macOS would save
 * every Allow and then never match it. Replaced only when the code hash
 * differs, which covers the binary, entitlements, identifier and Info.plist.
 */
export function installHostApp(bundled: string, installed: string): void {
  const exe = (app: string) => join(app, 'Contents', 'MacOS', 'patch-host');
  if (!existsSync(exe(bundled))) {
    throw new Error(`the macOS artifact carries no signed host app at ${bundled}`);
  }
  if (existsSync(exe(installed)) && sameRuntimeBinary(exe(installed), exe(bundled), 'darwin'))
    return;
  const tmp = `${installed}.new-${process.pid}`;
  const old = `${installed}.old-${process.pid}`;
  rmSync(tmp, { recursive: true, force: true });
  cpSync(bundled, tmp, { recursive: true });
  if (existsSync(installed)) renameSync(installed, old);
  renameSync(tmp, installed);
  rmSync(old, { recursive: true, force: true });
}

/** Which service manager this host has. Anything else is not a target. */
export function serviceManagerFor(platform: NodeJS.Platform): ServiceManager {
  if (platform === 'darwin') return 'launchd';
  if (platform === 'linux') return 'systemd';
  throw new Error(`unsupported platform: ${platform} (patch installs on macOS and Linux)`);
}

export function readBuildInfo(artifactDir: string): BuildInfo {
  const path = join(artifactDir, 'build-info.json');
  if (!existsSync(path)) {
    throw new Error(`${path} is missing — this is not a complete patch host artifact`);
  }
  const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<BuildInfo>;
  for (const key of ['version', 'gitSha', 'builtAt', 'target'] as const) {
    if (typeof raw[key] !== 'string' || raw[key]?.length === 0) {
      throw new Error(`${path}: missing "${key}" — the artifact is not stamped`);
    }
  }
  if (!isPlainVersion(raw.version)) {
    throw new Error(`${path}: "${raw.version}" is not a plain version, so it cannot name a folder`);
  }
  return raw as BuildInfo;
}

/**
 * Whether the installed runtime already is the bundled one. On macOS two builds
 * of the same signed node differ in the signature blob alone, so comparing bytes
 * rewrote the binary on every update and TCC (which keys its grant to the file)
 * asked again. The code directory hash covers the code, entitlements and
 * identifier but not the signature, so equal hashes mean nothing to replace.
 */
export function sameRuntimeBinary(
  installed: string,
  bundled: string,
  platform: NodeJS.Platform,
): boolean {
  if (platform === 'darwin') {
    return cdHash(installed) === cdHash(bundled);
  }
  return readFileSync(installed).equals(readFileSync(bundled));
}

function cdHash(file: string): string {
  // codesign writes its description to stderr, so read both streams.
  const r = spawnSync('codesign', ['-d', '-vvv', file], { encoding: 'utf8' });
  if (r.error) throw r.error;
  const out = `${r.stdout}\n${r.stderr}`;
  const m = /^CDHash=(\S+)$/m.exec(out);
  if (!m) throw new Error(`codesign reported no CDHash for ${file}: ${r.stderr.trim()}`);
  return m[1]!;
}

/** Why this artifact is not for this host, or undefined when it is. */
export function targetProblem(
  build: BuildInfo,
  platform: NodeJS.Platform,
  arch: string,
): string | undefined {
  const here = `${platform}-${arch}`;
  return build.target === here
    ? undefined
    : `this artifact is for ${build.target}, but this host is ${here}.\n` +
        'Nothing has been installed. Download the artifact for this platform and run that one.';
}

/**
 * Copy the artifact into `versions/<version>` and prove it whole. The version running now
 * is not touched. A release holding a link whose target is missing is broken (the host
 * loads native libraries through links), so it is removed again and refused.
 */
export function stageArtifact(artifactDir: string, patchHome: string, build: BuildInfo): string {
  const installDir = join(patchHome, 'versions', build.version);
  const inPlace = resolve(artifactDir) === resolve(installDir);
  try {
    if (!inPlace) {
      // Start from an empty dir: cpSync cannot merge a symlink onto one left by an earlier
      // install of this version (EEXIST).
      rmSync(installDir, { recursive: true, force: true });
      mkdirSync(installDir, { recursive: true });
      // verbatimSymlinks: without it Node rewrites relative links as absolute paths into the
      // (temporary) source dir, which dangle once it is deleted.
      cpSync(artifactDir, installDir, { recursive: true, verbatimSymlinks: true });
    }
  } catch (err) {
    rmSync(installDir, { recursive: true, force: true });
    if ((err as NodeJS.ErrnoException).code === 'ENOSPC') {
      throw new InstallerError(EXIT.disk, 'this computer is out of disk space');
    }
    throw err;
  }
  const dangling = findDanglingSymlinks(installDir);
  if (dangling.length > 0) {
    if (!inPlace) rmSync(installDir, { recursive: true, force: true });
    throw new InstallerError(
      EXIT.selfcheck,
      `release ${build.version} has dangling symlinks, so it was not installed: ${dangling.join(', ')}`,
    );
  }
  for (const exe of ['node', 'install']) {
    const p = join(installDir, exe);
    if (existsSync(p)) chmodSync(p, 0o755);
  }
  return installDir;
}

/** The runtime a build ships, which the self-check runs. */
function bundledRuntime(installDir: string, platform: NodeJS.Platform): string {
  return platform === 'darwin' ? hostAppExecutable(installDir) : join(installDir, 'node');
}

/**
 * Run the staged build's own runtime on its own host program and let it load: the bundle and
 * the native pieces it needs. A build that cannot do that is refused before anything is switched.
 */
export async function selfCheck(
  installDir: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const runtime = bundledRuntime(installDir, platform);
  try {
    await execFileAsync(runtime, [join(installDir, 'host.mjs'), '--self-check'], {
      timeout: 30_000,
      env: { HOME: env['HOME'] ?? '', USER: env['USER'] ?? '', PATH: env['PATH'] ?? '' },
    });
  } catch (err) {
    const e = err as { stderr?: string; message: string };
    throw new InstallerError(
      EXIT.selfcheck,
      `the build did not pass its own self-check: ${(e.stderr || e.message).trim().split('\n').slice(-3).join(' ')}`,
    );
  }
}

/**
 * Install the build's runtime where the service and the `patch` launcher run it from, and
 * return that path. One path, rewritten only when the binary itself changes, so the
 * single macOS privacy grant (Screen Recording, Accessibility, keyed to the executable)
 * stays valid across updates. Named "patch-host" rather than "node", so the one entry in the
 * privacy list is recognisably Patch's. On macOS it lives inside a minimal .app bundle with
 * its own bundle id, which gives TCC something to attach an Allow to.
 */
export function stableRuntimePath(patchHome: string, platform: NodeJS.Platform): string {
  const runtimeDir = join(patchHome, 'runtime');
  return platform === 'darwin' ? hostAppExecutable(runtimeDir) : join(runtimeDir, 'patch-host');
}

export function installRuntime(
  patchHome: string,
  installDir: string,
  platform: NodeJS.Platform,
): string {
  const runtimeDir = join(patchHome, 'runtime');
  const stableNode = stableRuntimePath(patchHome, platform);
  mkdirSync(runtimeDir, { recursive: true });
  const bundledNode = join(installDir, 'node');
  if (platform === 'darwin') {
    installHostApp(join(installDir, 'Patch Host.app'), join(runtimeDir, 'Patch Host.app'));
  } else if (existsSync(bundledNode)) {
    const same = existsSync(stableNode) && sameRuntimeBinary(stableNode, bundledNode, platform);
    if (!same) {
      const tmp = `${stableNode}.new-${process.pid}`;
      copyFileSync(bundledNode, tmp);
      chmodSync(tmp, 0o755);
      renameSync(tmp, stableNode);
    }
  }
  return stableNode;
}
