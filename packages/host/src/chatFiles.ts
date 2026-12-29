// Which files belong to a chat, and reading one: the only place that decides either. A path is judged by where
// it really leads, and what is read is the file that was judged, whatever its name points at by then.

import {
  closeSync,
  fstatSync,
  ftruncateSync,
  lstatSync,
  openSync,
  readlinkSync,
  readSync,
  realpathSync,
  writeSync,
  type Stats,
} from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { refuse } from './control/refusal.js';
import { isOpenAt, metLink, OPEN_NO_LINKS, WRITE_NO_LINKS } from './openedFile.js';
import { escapesFolder } from './pathEscape.js';
import { prompts } from './promptStore.js';

export class ArtifactInputError extends Error {
  override readonly name = 'ArtifactInputError';
}
export class ArtifactNotFoundError extends Error {
  override readonly name = 'ArtifactNotFoundError';
}

/** The folders that are a chat's own: the one it works in, and `extraRoots` it owns besides. */
export interface ChatFileRoots {
  folder: string;
  extraRoots: readonly string[];
  /** Whether the file at a real path is one no chat may read, or write, whoever allows it. */
  barred: (realPath: string, op: 'read' | 'write') => boolean;
}

/** A file as it was when it was judged. */
export interface PinnedFile {
  /** As the caller named it, made absolute. */
  absPath: string;
  /** What the chat calls it: relative when named inside the chat's folder, else `absPath`. */
  relPath: string;
  /** Every link and `..` resolved. */
  realPath: string;
  /** It really lies in one of the chat's own folders. */
  own: boolean;
  size: number;
  dev: number;
  ino: number;
  /** Why it cannot be read, for `readPinned` to say: of what lies beyond the chat's folders, nothing is told without a person's leave. */
  trouble?: Error;
}

export interface SizeLimit {
  label: string;
  max: number;
}

const absent = (err: unknown): boolean =>
  ['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '');

const same = (a: Pick<Stats, 'dev' | 'ino'>, b: Pick<Stats, 'dev' | 'ino'>): boolean =>
  a.dev === b.dev && a.ino === b.ino;

const changed = (path: string) =>
  refuse(
    409,
    'file_changed',
    `${path} is not the file that was checked: it was replaced meanwhile. Nothing was read.`,
  );

/** The real path, or undefined when nothing is there. */
function realPathOf(path: string): string | undefined {
  try {
    return realpathSync.native(path);
  } catch (err) {
    if (absent(err)) return undefined;
    throw err;
  }
}

/** Where the link at `path` leads, or undefined when it is not one. */
function linkedFrom(path: string): string | undefined {
  try {
    return resolve(realpathSync.native(dirname(path)), readlinkSync(path));
  } catch {
    return undefined;
  }
}

/** Where `absPath` really is, as far as it exists. A link to nothing leads where it says. */
function realPlaceOf(absPath: string): string {
  let above = absPath;
  let rest = '';
  for (;;) {
    try {
      return join(realpathSync.native(above), rest);
    } catch (err) {
      const linked = absent(err) ? linkedFrom(above) : undefined;
      if (linked === undefined) {
        if (above === dirname(above)) throw err;
        rest = join(basename(above), rest);
      }
      above = linked ?? dirname(above);
    }
  }
}

/** Opens what `absPath` leads to and hands over the open file with the path it has. */
function withOpened<T>(absPath: string, use: (fd: number, realPath: string, stat: Stats) => T): T {
  const realPath = realPathOf(absPath);
  if (realPath === undefined) throw new ArtifactNotFoundError(absPath);
  let fd: number;
  try {
    fd = openSync(realPath, OPEN_NO_LINKS);
  } catch (err) {
    throw metLink(err) ? changed(realPath) : err;
  }
  try {
    if (!isOpenAt(fd, realPath)) throw changed(realPath);
    return use(fd, realPath, fstatSync(fd));
  } finally {
    closeSync(fd);
  }
}

const isOwn = ({ folder, extraRoots }: ChatFileRoots, realPath: string): boolean =>
  [folder, ...extraRoots].some((root) => {
    const real = realPathOf(root);
    return real !== undefined && !escapesFolder(relative(real, realPath));
  });

function named(folder: string, path: string): { absPath: string; relPath: string } {
  const absPath = resolve(folder, path);
  const relPath = relative(resolve(folder), absPath);
  return { absPath, relPath: escapesFolder(relPath) ? absPath : relPath };
}

const outside = ({ folder, extraRoots }: ChatFileRoots, path: string): ArtifactInputError => {
  const roots = [`the chat folder ${resolve(folder)}`, ...extraRoots.map((r) => resolve(r))];
  return new ArtifactInputError(`path must resolve inside ${roots.join(' or ')} (got ${path})`);
};

const unlessBarred = (
  roots: ChatFileRoots,
  realPath: string,
  op: 'read' | 'write' = 'read',
): void => {
  if (roots.barred(realPath, op)) throw refuse(403, 'host_keys', prompts.text('denial.host-keys'));
};

/** Where `path` really is and whether that is the chat's own, whether or not anything is there. */
export function placeOf(
  roots: ChatFileRoots,
  path: string,
  op: 'read' | 'write' = 'read',
): Pick<PinnedFile, 'absPath' | 'relPath' | 'realPath' | 'own'> {
  const name = named(roots.folder, path);
  const realPath = realPlaceOf(name.absPath);
  unlessBarred(roots, realPath, op);
  return { ...name, realPath, own: isOwn(roots, realPath) };
}

/** Judges the file at `path`, absolute or relative to the chat's folder. */
export function pinFile(
  roots: ChatFileRoots,
  path: string,
  { label, max }: SizeLimit = { label: 'file', max: Infinity },
): PinnedFile {
  const name = named(roots.folder, path);
  try {
    return withOpened(name.absPath, (_fd, realPath, stat) => {
      unlessBarred(roots, realPath);
      if (!stat.isFile()) throw new ArtifactInputError(`not a file: ${name.absPath}`);
      if (stat.size > max) {
        throw new ArtifactInputError(`${label} is ${stat.size} bytes — the limit is ${max}`);
      }
      const { size, dev, ino } = stat;
      return { ...name, realPath, own: isOwn(roots, realPath), size, dev, ino };
    });
  } catch (err) {
    const place = placeOf(roots, path);
    if (place.own) throw err;
    return { ...place, size: 0, dev: 0, ino: 0, trouble: err as Error };
  }
}

/** `file`, or an error when it is not the chat's own: for what no single yes from a person would cover. */
export function ownFile<F extends Pick<PinnedFile, 'own' | 'absPath'>>(
  roots: ChatFileRoots,
  file: F,
): F {
  if (!file.own) throw outside(roots, file.absPath);
  return file;
}

/** Writes `text` at a real path `placeOf` has judged, or refuses when a link has been put on the way there since. */
export function writePlaced(realPath: string, text: string): void {
  let fd: number;
  try {
    fd = openSync(realPath, WRITE_NO_LINKS, 0o600);
  } catch (err) {
    throw metLink(err) ? changed(realPath) : err;
  }
  try {
    if (!isOpenAt(fd, realPath)) throw changed(realPath);
    ftruncateSync(fd);
    writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
}

/** What is at a place `placeOf` judged, or a refusal when a link has been put on the way there since. */
export function statPlaced({ absPath, realPath }: Pick<PinnedFile, 'absPath' | 'realPath'>): Stats {
  const now = realPathOf(realPath);
  if (now === undefined) throw new ArtifactNotFoundError(absPath);
  if (now !== realPath) throw changed(realPath);
  return lstatSync(realPath);
}

/** The first `max` bytes of a pinned file, or a refusal when another file has taken its place. */
export function readPinned(file: PinnedFile, max = Infinity): Buffer {
  if (file.trouble) throw file.trouble;
  return withOpened(file.realPath, (fd, realPath, stat) => {
    if (realPath !== file.realPath || !same(stat, file)) throw changed(file.realPath);
    const bytes = Buffer.alloc(Math.min(file.size, max));
    let read = 0;
    while (read < bytes.length) {
      const n = readSync(fd, bytes, read, bytes.length - read, read);
      if (n === 0) break;
      read += n;
    }
    return bytes.subarray(0, read);
  });
}

/** Where a pinned file is, for what opens it by name itself, or a refusal when another file has taken its place. */
export function pathOfPinned(file: PinnedFile): string {
  readPinned(file, 0);
  return file.realPath;
}

/** Where a new file at `path` would really be written, which must be in one of the chat's own folders. */
export function placeForNewFile(
  roots: ChatFileRoots,
  path: string,
): { absPath: string; relPath: string; realPath: string } {
  const name = named(roots.folder, path);
  const above = realPlaceOf(dirname(name.absPath));
  if (!isOwn(roots, above)) throw outside(roots, path);
  return { ...name, realPath: join(above, basename(name.absPath)) };
}
