// Saving a file the web page made (Report a problem's zip, spec/21) into the
// person's Downloads folder, under a name that does not overwrite one already
// there. Free of any electron runtime import so it tests under plain node.

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';

/** `name`, or `name (2)`, `name (3)`… before the extension: the first that is free in `dir`. */
export function freeDownloadPath(
  dir: string,
  name: string,
  exists: (path: string) => boolean = existsSync,
): string {
  const safe = basename(name);
  if (safe === '' || safe === '.' || safe === '..') throw new Error('save-download: no file name');
  const ext = extname(safe);
  const stem = safe.slice(0, safe.length - ext.length);
  for (let n = 1; ; n++) {
    const path = join(dir, n === 1 ? safe : `${stem} (${n})${ext}`);
    if (!exists(path)) return path;
  }
}

/** Write `bytes` into `dir` and return where it went. */
export function saveDownload(dir: string, name: string, bytes: Uint8Array): string {
  mkdirSync(dir, { recursive: true });
  const path = freeDownloadPath(dir, name);
  writeFileSync(path, bytes);
  return path;
}

/** "macOS 26.3", "Windows 10.0.26100", "Linux 6.8": the OS as a report names it. */
export function systemVersionLabel(platform: NodeJS.Platform, version: string): string {
  const name =
    platform === 'darwin'
      ? 'macOS'
      : platform === 'win32'
        ? 'Windows'
        : platform === 'linux'
          ? 'Linux'
          : platform;
  return `${name} ${version}`;
}
