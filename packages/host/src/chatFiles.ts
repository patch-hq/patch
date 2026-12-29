// Which files belong to a chat, and reading one: the only place that decides either. A path is judged by where
// it really leads, and what is read is the file that was judged, whatever its name points at by then.

import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  type Stats,
} from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { refuse } from './control/refusal.js';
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
  /** Whether the file at a real path is one no chat may read, whoever allows it. */
  barred: (realPath: string) => boolean;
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

/** Opens what `absPath` leads to and hands over the open file with the path it has. */
function withOpened<T>(absPath: string, use: (fd: number, realPath: string, stat: Stats) => T): T {
  const realPath = realPathOf(absPath);
  if (realPath === undefined) throw new ArtifactNotFoundError(absPath);
  // Not blocking: a pipe put there would hold the whole host until something wrote to it.
  const fd = openSync(realPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    // A folder on the way may have become a link before the open.
    const there = lstatSync(realPath, { throwIfNoEntry: false });
    if (!there || !same(there, stat) || realPathOf(realPath) !== realPath) throw changed(realPath);
    return use(fd, realPath, stat);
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

/** Judges the file at `path`, absolute or relative to the chat's folder. */
export function pinFile(
  roots: ChatFileRoots,
  path: string,
  { label, max }: SizeLimit = { label: 'file', max: Infinity },
): PinnedFile {
  const name = named(roots.folder, path);
  return withOpened(name.absPath, (_fd, realPath, stat) => {
    if (roots.barred(realPath)) throw refuse(403, 'host_keys', prompts.text('denial.host-keys'));
    if (!stat.isFile()) throw new ArtifactInputError(`not a file: ${name.absPath}`);
    if (stat.size > max) {
      throw new ArtifactInputError(`${label} is ${stat.size} bytes — the limit is ${max}`);
    }
    const { size, dev, ino } = stat;
    return { ...name, realPath, own: isOwn(roots, realPath), size, dev, ino };
  });
}

/** `file`, or an error when it is not the chat's own: for what no single yes from a person would cover. */
export function ownFile<F extends PinnedFile>(roots: ChatFileRoots, file: F): F {
  if (!file.own) throw outside(roots, file.absPath);
  return file;
}

/** The first `max` bytes of a pinned file, or a refusal when another file has taken its place. */
export function readPinned(file: PinnedFile, max = Infinity): Buffer {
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
  let above = dirname(name.absPath);
  let rest = basename(name.absPath);
  let real = realPathOf(above);
  while (real === undefined) {
    rest = join(basename(above), rest);
    above = dirname(above);
    real = realPathOf(above);
  }
  if (!isOwn(roots, real)) throw outside(roots, path);
  return { ...name, realPath: join(real, rest) };
}
