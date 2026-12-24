// `~/.patch/current`: the symlink that says which version the host runs next.

import { existsSync, readlinkSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { basename, join } from 'node:path';

export const versionDir = (patchHome: string, version: string): string =>
  join(patchHome, 'versions', version);

/** The version `current` points at, or undefined when there is no link. */
export function currentVersion(patchHome: string): string | undefined {
  try {
    return basename(readlinkSync(join(patchHome, 'current')));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
}

/** Point `current` at `version`'s folder in one atomic step. */
export function flipCurrent(patchHome: string, version: string): void {
  const link = join(patchHome, 'current');
  const tmp = `${link}.flip-${process.pid}`;
  rmSync(tmp, { force: true });
  symlinkSync(versionDir(patchHome, version), tmp);
  renameSync(tmp, link);
}

/** A version is one path segment of digits, dots and an optional semver suffix: never a path. */
export const isPlainVersion = (v: unknown): v is string =>
  typeof v === 'string' && /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(v);

/** Whether `version` is a plain version name with its folder on this disk. */
export const isKept = (patchHome: string, version: unknown): version is string =>
  isPlainVersion(version) && existsSync(versionDir(patchHome, version));
