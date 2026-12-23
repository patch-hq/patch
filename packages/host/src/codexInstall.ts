// Installing the pinned Codex runtime without npm (spec/02 § Agent backends).
//
// The runtime used to be `npm install @openai/codex@<pinned>`, which needs a
// Node toolchain on the host. A computer with nothing installed has none: the
// host carries its own Node, but not npm. So ChatGPT sign-in, and every Codex
// chat, failed there with `spawn npm ENOENT`.
//
// The package is two tarballs on the npm registry: `@openai/codex` (a Node
// launcher) and its per-platform package, which holds the native `codex`
// binary. This fetches both from the registry, checks each against the digest
// this build pins for it (@patch/auth pins.json), and unpacks them into the same layout npm
// would leave — `node_modules/@openai/codex/package.json`, and
// `node_modules/.bin/codex` — so nothing that reads the runtime changes. The
// launcher in `.bin` is a shell script that runs the native binary directly,
// with the environment the Node launcher would have given it, so no Node is
// needed to start Codex either.
//
// NO FALLBACK: an unsupported platform or unpinned version, a download that
// fails, or a tarball that does not match its pin stops the install with what went wrong.

import { execFile } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { PINS, downloadPinned, type PinnedDownload } from '@patch/auth';

const run = promisify(execFile);

const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;

/** Codex's own name for each platform it ships a binary for (its `bin/codex.js`). */
export function codexTarget(
  platform: NodeJS.Platform,
  arch: string,
): { triple: string; suffix: string } {
  const table: Record<string, { triple: string; suffix: string }> = {
    'darwin-arm64': { triple: 'aarch64-apple-darwin', suffix: 'darwin-arm64' },
    'darwin-x64': { triple: 'x86_64-apple-darwin', suffix: 'darwin-x64' },
    'linux-x64': { triple: 'x86_64-unknown-linux-musl', suffix: 'linux-x64' },
    'linux-arm64': { triple: 'aarch64-unknown-linux-musl', suffix: 'linux-arm64' },
  };
  const hit = table[`${platform}-${arch}`];
  if (!hit) throw new Error(`ChatGPT publishes no build for ${platform}-${arch}`);
  return hit;
}

/** The launcher npm's `.bin/codex` would be, without Node in between. */
export function codexLauncher(root: string, triple: string, suffix: string): string {
  const pkg = join(root, 'node_modules/@openai/codex');
  const bin = join(root, `node_modules/@openai/codex-${suffix}/vendor/${triple}/bin/codex`);
  const q = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;
  return [
    '#!/bin/sh',
    '# Written by the Patch host (codexInstall.ts): runs the pinned native Codex.',
    `CODEX_MANAGED_PACKAGE_ROOT=${q(pkg)}`,
    'CODEX_MANAGED_BY_NPM=1',
    'export CODEX_MANAGED_PACKAGE_ROOT CODEX_MANAGED_BY_NPM',
    `exec ${q(bin)} "$@"`,
    '',
  ].join('\n');
}

export interface RegistryInstallDeps {
  fetchImpl?: typeof fetch;
  /** Unpacks a .tgz into a directory, dropping the leading `package/`. */
  untar?: (file: string, dest: string) => Promise<void>;
  platform?: NodeJS.Platform;
  arch?: string;
  /** The pinned tarballs; a test supplies its own. */
  pins?: { version: string; packages: Record<string, PinnedDownload> };
}

async function systemUntar(file: string, dest: string): Promise<void> {
  await run('tar', ['-xzf', file, '-C', dest, '--strip-components=1'], {
    timeout: 5 * 60_000,
    maxBuffer: 1024 * 1024,
  });
}

/** Install `@openai/codex@<version>` for this platform into `root`, npm-shaped. */
export async function installCodexFromRegistry(
  root: string,
  version: string,
  deps: RegistryInstallDeps = {},
): Promise<void> {
  const { triple, suffix } = codexTarget(
    deps.platform ?? process.platform,
    deps.arch ?? process.arch,
  );
  const pins = deps.pins ?? PINS.codex;
  if (pins.version !== version) {
    throw new Error(
      `this build pins Codex ${pins.version}, not ${version}: refusing an unverified download`,
    );
  }
  const untar = deps.untar ?? systemUntar;
  const work = mkdtempSync(join(tmpdir(), 'patch-codex-'));
  const download = async (key: string): Promise<string> => {
    const packages: Record<string, PinnedDownload> = pins.packages;
    const pin = packages[key];
    if (!pin) throw new Error(`this build pins no Codex package for ${key}`);
    const file = join(work, `codex-${key}.tgz`);
    await downloadPinned(pin, file, {
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    });
    return file;
  };
  try {
    const launcherTgz = await download('launcher');
    const nativeTgz = await download(suffix);
    const pkg = join(root, 'node_modules/@openai/codex');
    const native = join(root, `node_modules/@openai/codex-${suffix}`);
    for (const dir of [pkg, native]) {
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
    }
    await untar(launcherTgz, pkg);
    await untar(nativeTgz, native);
    const bin = join(root, 'node_modules/.bin');
    mkdirSync(bin, { recursive: true });
    // An npm install left a symlink here; writing through it would overwrite its target.
    rmSync(join(bin, 'codex'), { force: true });
    writeFileSync(join(bin, 'codex'), codexLauncher(root, triple, suffix));
    chmodSync(join(bin, 'codex'), 0o755);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
