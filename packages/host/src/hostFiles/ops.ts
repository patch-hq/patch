// The disk operations of the host file service (spec/02 § Files). Each takes a
// canonical absolute path and either returns what the response carries or
// throws a `HostFileError`.

import { randomBytes } from 'node:crypto';
import type { Stats } from 'node:fs';
import {
  type FileHandle,
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rename,
  rmdir,
  stat,
  unlink,
} from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { HostFilesEntry } from '@patch/wire';
import {
  listChildDirsWithin,
  listingDeniedMessage,
  listingPendingMessage,
  listingTimeoutMessage,
} from '../boundedListing.js';
import {
  changedOnDisk,
  contentVersion,
  fsError,
  HOST_FILE_MAX_BYTES,
  HOST_RAW_MAX_BYTES,
  HostFileError,
  isUtf8Text,
} from './errors.js';

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
const STAT_BATCH = 128;

/** How an operation gets from the path it was given to what is on the disk. */
export interface Reach {
  /** Where a write to `path` lands. */
  real(path: string): Promise<string>;
  /** The file at `path`, open for reading. */
  open(path: string): Promise<FileHandle>;
  /** Runs `use` with a name for `folder`, which is `path` or holds it. */
  within<T>(folder: string, path: string, use: (at: string) => Promise<T>): Promise<T>;
}

/** Wherever each name leads as it is used: a person's own request. */
export const byName: Reach = {
  real: (path) => realpath(path),
  open: (path) => open(path, 'r'),
  within: (folder, _path, use) => use(folder),
};

/** Runs `use` with a name for `path` itself, link or not, in the folder that holds it. */
const itself = <T>(reach: Reach, path: string, use: (at: string) => Promise<T>): Promise<T> =>
  reach.within(dirname(path), path, (folder) => use(join(folder, basename(path))));

export interface Listing {
  path: string;
  parent: string | null;
  entries: HostFilesEntry[];
}

export interface FileRead {
  path: string;
  content: string;
  size: number;
  version: string;
}

export interface FileWritten {
  path: string;
  size: number;
  version: string;
  /** What the file held before this write. */
  before: string;
}

async function statOrThrow(path: string) {
  try {
    return await stat(path);
  } catch (err) {
    throw fsError(err, path);
  }
}

async function entryOf(dir: string, d: import('node:fs').Dirent): Promise<HostFilesEntry> {
  // A symlink is listed as what it points at (a linked skills dir is a dir to
  // the person browsing), and a dangling one as `other` rather than dropped.
  let type: HostFilesEntry['type'] = d.isDirectory() ? 'dir' : d.isFile() ? 'file' : 'other';
  let size: number | undefined;
  if (d.isSymbolicLink() || d.isFile()) {
    try {
      const s = await stat(join(dir, d.name));
      type = s.isDirectory() ? 'dir' : s.isFile() ? 'file' : 'other';
      if (s.isFile()) size = s.size;
    } catch {
      type = 'other';
    }
  }
  return { name: d.name, type, ...(size !== undefined ? { size } : {}) };
}

export async function list(path: string, reach = byName): Promise<Listing> {
  if (!(await statOrThrow(path)).isDirectory()) {
    throw new HostFileError('not_a_directory', `not a directory: ${path}`);
  }
  // Probe the directory out of process first: a macOS privacy prompt blocks an
  // in-process read indefinitely and ties up a threadpool thread each time.
  const probe = await listChildDirsWithin(path);
  if (probe.kind === 'pending') throw new HostFileError('internal', listingPendingMessage(path));
  if (probe.kind === 'denied') {
    throw new HostFileError('permission_denied', listingDeniedMessage(path));
  }
  if (probe.kind === 'timeout') throw new HostFileError('internal', listingTimeoutMessage(path));
  const entries: HostFilesEntry[] = [];
  try {
    await reach.within(path, path, async (folder) => {
      const dirents = await readdir(folder, { withFileTypes: true });
      for (let i = 0; i < dirents.length; i += STAT_BATCH) {
        entries.push(
          ...(await Promise.all(dirents.slice(i, i + STAT_BATCH).map((d) => entryOf(folder, d)))),
        );
      }
    });
  } catch (err) {
    throw fsError(err, path);
  }
  entries.sort(
    (a, b) =>
      Number(b.type === 'dir') - Number(a.type === 'dir') || collator.compare(a.name, b.name),
  );
  return { path, parent: path === '/' ? null : dirname(path), entries };
}

/** Runs `use` with the regular file at `path`, open. */
async function withFile<T>(
  path: string,
  reach: Reach,
  use: (file: FileHandle, info: Stats) => Promise<T>,
): Promise<T> {
  const requireFile = (info: Stats): Stats => {
    if (!info.isFile()) throw new HostFileError('not_a_file', `not a file: ${path}`);
    return info;
  };
  // Before opening too: to open a pipe is to wait on it, and a folder can raise a macOS privacy prompt.
  requireFile(await statOrThrow(path));
  try {
    const file = await reach.open(path);
    try {
      return await use(file, requireFile(await file.stat()));
    } finally {
      await file.close();
    }
  } catch (err) {
    throw fsError(err, path);
  }
}

const readWhole = (path: string, cap: number, reach: Reach) =>
  withFile(path, reach, async (file, { size, mode }) => {
    if (size > cap) {
      throw new HostFileError('too_large', `${path} is ${size} bytes; files up to ${cap} open`);
    }
    return { bytes: await file.readFile(), mode: mode & 0o7777 };
  });

export async function read(path: string, reach = byName): Promise<FileRead> {
  const { bytes } = await readWhole(path, HOST_FILE_MAX_BYTES, reach);
  if (!isUtf8Text(bytes)) throw new HostFileError('binary', `${path} is not UTF-8 text`);
  return {
    path,
    content: bytes.toString('utf8'),
    size: bytes.length,
    version: contentVersion(bytes),
  };
}

export interface FileRaw {
  path: string;
  size: number;
  version: string;
  dataBase64: string;
}

export async function readRaw(path: string, reach = byName): Promise<FileRaw> {
  const { bytes } = await readWhole(path, HOST_RAW_MAX_BYTES, reach);
  return {
    path,
    size: bytes.length,
    version: contentVersion(bytes),
    dataBase64: bytes.toString('base64'),
  };
}

export async function write(
  path: string,
  content: string,
  baseVersion: string,
  reach = byName,
): Promise<FileWritten> {
  if (Buffer.byteLength(content, 'utf8') > HOST_FILE_MAX_BYTES) {
    throw new HostFileError('too_large', `content is over ${HOST_FILE_MAX_BYTES} bytes`);
  }
  const { bytes: current, mode } = await readWhole(path, HOST_FILE_MAX_BYTES, reach);
  if (contentVersion(current) !== baseVersion) {
    throw changedOnDisk(path);
  }
  const bytes = Buffer.from(content, 'utf8');
  // Temp file beside the target (same filesystem, so the rename is atomic),
  // fsynced, then renamed over it: a reader sees the whole old file or the
  // whole new one, never half.
  const replace = async (target: string): Promise<void> => {
    const tmp = join(
      dirname(target),
      `.${basename(target)}.patch-tmp-${randomBytes(6).toString('hex')}`,
    );
    try {
      const fh = await open(tmp, 'wx', mode);
      try {
        await fh.chmod(mode); // open()'s mode is narrowed by the umask; restore the file's own.
        await fh.writeFile(bytes);
        await fh.sync();
      } finally {
        await fh.close();
      }
      await rename(tmp, target);
    } catch (err) {
      await unlink(tmp).catch(() => undefined);
      throw err;
    }
  };
  try {
    // To what the path REALLY is: renaming a temp file over a symlink would
    // replace the link with a plain file and leave its target unedited.
    await itself(reach, await reach.real(path), replace);
  } catch (err) {
    throw fsError(err, path);
  }
  return {
    path,
    size: bytes.length,
    version: contentVersion(bytes),
    before: current.toString('utf8'),
  };
}

/** `wx` is the race-free "only if it is not already there": a check first would leave a window. */
export async function create(path: string, reach = byName): Promise<void> {
  try {
    await itself(reach, path, async (at) => (await open(at, 'wx', 0o644)).close());
  } catch (err) {
    throw fsError(err, path);
  }
}

/** Not recursive: a mistyped intermediate directory would be made silently and the real one never. */
export async function makeDirectory(path: string, reach = byName): Promise<void> {
  try {
    await itself(reach, path, (at) => mkdir(at));
  } catch (err) {
    throw fsError(err, path);
  }
}

export async function move(path: string, to: string, reach = byName): Promise<void> {
  try {
    await lstat(path);
  } catch (err) {
    throw fsError(err, path);
  }
  try {
    await itself(reach, path, (from) =>
      itself(reach, to, async (into) => {
        // rename() replaces an existing destination silently, so it is checked first. lstat, so a
        // dangling link there still counts as taken; rename also moves a link itself, never its target.
        const taken = await lstat(into).then(
          () => true,
          (err: NodeJS.ErrnoException) => {
            if (err.code === 'ENOENT') return false;
            throw err;
          },
        );
        if (taken) throw new HostFileError('exists', `already exists: ${to}`);
        await rename(from, into);
      }),
    );
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EXDEV') {
      throw new HostFileError('internal', `cannot move across filesystems: ${path} to ${to}`);
    }
    throw fsError(err, to);
  }
}

/** One file, one link or one empty directory. */
export async function remove(path: string, reach = byName): Promise<void> {
  try {
    await itself(reach, path, async (at) =>
      (await lstat(at)).isDirectory() ? rmdir(at) : unlink(at),
    );
  } catch (err) {
    throw fsError(err, path);
  }
}

export const tail = (path: string, tailBytes: number, reach = byName): Promise<FileRead> =>
  withFile(path, reach, async (file, { size }) => {
    const start = Math.max(0, size - tailBytes);
    const buf = Buffer.alloc(size - start);
    const { bytesRead } = await file.read(buf, 0, buf.length, start);
    let bytes = buf.subarray(0, bytesRead);
    // Start on a line boundary so a cut mid-line (or mid-character) is dropped.
    if (start > 0) {
      const nl = bytes.indexOf(0x0a);
      bytes = nl === -1 ? Buffer.alloc(0) : bytes.subarray(nl + 1);
    }
    return { path, content: bytes.toString('utf8'), size, version: contentVersion(bytes) };
  });
