// The web UI as one complete, verifiable version (spec/11 § Desktop web bundle).
// The desktop app carries its screens and downloads a newer set from the server
// it is connected to; this describes the set the server is serving: every file
// with its size and sha256, so the app can check what it fetched is whole.

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { readWebLayer } from './version-report.js';

export interface WebBundleFile {
  /** Relative to `/app/`, forward slashes. */
  path: string;
  size: number;
  sha256: string;
}

export interface WebBundleManifest {
  version: string;
  gitSha: string | null;
  builtAt: string | null;
  /** The wire protocol the server speaks, and the oldest surface protocol it still serves. */
  protocol: number;
  minSurfaceProtocol: number;
  files: WebBundleFile[];
}

async function walk(dir: string, out: string[]): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) await walk(full, out);
    else if (entry.isFile()) out.push(full);
  }
}

/** Every file under `root`, which is what the server serves under `/app/`, in path order. */
async function listFiles(root: string): Promise<WebBundleFile[]> {
  const paths: string[] = [];
  await walk(root, paths);
  const files: WebBundleFile[] = [];
  for (const full of paths.sort()) {
    const hash = createHash('sha256');
    await pipeline(createReadStream(full), hash);
    files.push({
      path: relative(root, full).split(sep).join('/'),
      size: (await stat(full)).size,
      sha256: hash.digest('hex'),
    });
  }
  return files;
}

/**
 * Describes the SPA under `root`. Null when `root` holds no stamped build: a
 * web folder with no version.json cannot be named, so it is not offered.
 */
export async function describeWebBundle(
  root: string,
  protocols: { protocol: number; minSurfaceProtocol: number },
): Promise<WebBundleManifest | null> {
  const layer = readWebLayer(root);
  if (layer === null || layer.version === 'unstamped') return null;
  return {
    version: layer.version,
    gitSha: layer.gitSha,
    builtAt: layer.builtAt,
    ...protocols,
    files: await listFiles(root),
  };
}

/** The release file the signed release.json names, which the desktop app installs its screens from. */
export const RELEASE_WEB_BUNDLE = 'web-bundle.json';

export interface ReleaseWebBundle {
  version: string;
  files: { path: string; bytes: number; sha256: string }[];
}

/** The content of `web-bundle.json` for the release whose SPA is under `root`. */
export async function describeReleaseWebBundle(root: string): Promise<ReleaseWebBundle> {
  const layer = readWebLayer(root);
  if (layer === null || layer.version === 'unstamped') {
    throw new Error(`${root} holds no stamped web build, so a release cannot describe it`);
  }
  const files = await listFiles(root);
  return {
    version: layer.version,
    files: files.map(({ path, size, sha256 }) => ({ path, bytes: size, sha256 })),
  };
}
