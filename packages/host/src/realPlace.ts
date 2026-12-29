// Where a path really leads on this disk, for whoever has to judge what opening or making it would touch.

import { existsSync, lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { basename, dirname, join, parse, resolve, sep } from 'node:path';

/** The most links in a row an operating system follows. */
const MAX_LINKS = 40;
/** No operating system opens a longer path. */
const MAX_PATH = process.platform === 'win32' ? 32_767 : 4_096;
/** Linux's names for the opening program's own folders and open files, which are not this process's. */
const THE_OPENERS_OWN = /^\/proc\/(thread-)?self\/(task\/\d+\/)?(cwd|root|fd\/\d+\/.)/;

function isThere(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

function linkAt(path: string): string | undefined {
  try {
    return readlinkSync(path);
  } catch {
    return undefined; // Not a link.
  }
}

/** The part of an absolute path that is there, and what follows it. */
export function splitAtMissing(path: string): [there: string, rest: string] {
  let at = path;
  if (at.length > MAX_PATH) at = at.slice(0, at.lastIndexOf(sep, MAX_PATH)) || parse(path).root;
  while (!isThere(at) && dirname(at) !== at) at = dirname(at);
  return [at, path.slice(at.length)];
}

/**
 * An absolute `path` through every symlink, as far as it exists, one to a file not made yet included; case is
 * the disk's own. Throws for a name that opens something this process cannot tell the place of.
 */
export function real(path: string, links = MAX_LINKS): string {
  if (THE_OPENERS_OWN.test(path)) throw new Error(`${path} is another place to each program`);
  const [there, rest] = splitAtMissing(path);
  if (existsSync(there)) return join(realpathSync.native(there), rest);
  const parent = real(dirname(there), links);
  const link = links > 0 ? linkAt(there) : undefined;
  return link === undefined
    ? join(parent, basename(there), rest)
    : real(join(resolve(parent, link), rest), links - 1);
}
