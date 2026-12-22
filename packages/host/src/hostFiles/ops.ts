// The disk operations of the host file service (spec/02 § Files). Each takes a
// canonical absolute path and either returns what the response carries or
// throws a `HostFileError`.

import { randomBytes } from 'node:crypto';
import {
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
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
  contentVersion,
  fsError,
  HOST_FILE_MAX_BYTES,
  HOST_RAW_MAX_BYTES,
  HostFileError,
  isUtf8Text,
} from './errors.js';

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
const STAT_BATCH = 128;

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

export async function list(path: string): Promise<Listing> {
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
  let dirents;
  try {
    dirents = await readdir(path, { withFileTypes: true });
  } catch (err) {
    throw fsError(err, path);
  }
  const entries: HostFilesEntry[] = [];
  for (let i = 0; i < dirents.length; i += STAT_BATCH) {
    entries.push(
      ...(await Promise.all(dirents.slice(i, i + STAT_BATCH).map((d) => entryOf(path, d)))),
    );
  }
  entries.sort(
    (a, b) =>
      Number(b.type === 'dir') - Number(a.type === 'dir') || collator.compare(a.name, b.name),
  );
  return { path, parent: path === '/' ? null : dirname(path), entries };
}

/** Stat a path that must be an existing regular file within the size cap. */
async function requireFile(path: string, cap: number): Promise<void> {
  const info = await statOrThrow(path);
  if (!info.isFile()) throw new HostFileError('not_a_file', `not a file: ${path}`);
  if (info.size > cap) {
    throw new HostFileError('too_large', `${path} is ${info.size} bytes; files up to ${cap} open`);
  }
}

export async function read(path: string): Promise<FileRead> {
  await requireFile(path, HOST_FILE_MAX_BYTES);
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch (err) {
    throw fsError(err, path);
  }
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

export async function readRaw(path: string): Promise<FileRaw> {
  await requireFile(path, HOST_RAW_MAX_BYTES);
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch (err) {
    throw fsError(err, path);
  }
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
): Promise<FileWritten> {
  if (Buffer.byteLength(content, 'utf8') > HOST_FILE_MAX_BYTES) {
    throw new HostFileError('too_large', `content is over ${HOST_FILE_MAX_BYTES} bytes`);
  }
  await requireFile(path, HOST_FILE_MAX_BYTES);
  // Write to what the path REALLY is: renaming a temp file over a symlink would
  // replace the link with a plain file and leave its target unedited.
  let target: string;
  let current: Buffer;
  let mode: number;
  try {
    target = await realpath(path);
    current = await readFile(target);
    mode = (await stat(target)).mode & 0o7777;
  } catch (err) {
    throw fsError(err, path);
  }
  if (contentVersion(current) !== baseVersion) {
    throw new HostFileError(
      'conflict',
      `${path} changed on disk since it was opened; reopen it to see the new version`,
    );
  }
  const bytes = Buffer.from(content, 'utf8');
  // Temp file beside the target (same filesystem, so the rename is atomic),
  // fsynced, then renamed over it: a reader sees the whole old file or the
  // whole new one, never half.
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
export async function create(path: string): Promise<void> {
  try {
    await (await open(path, 'wx', 0o644)).close();
  } catch (err) {
    throw fsError(err, path);
  }
}

/** Not recursive: a mistyped intermediate directory would be made silently and the real one never. */
export async function makeDirectory(path: string): Promise<void> {
  try {
    await mkdir(path);
  } catch (err) {
    throw fsError(err, path);
  }
}

export async function move(path: string, to: string): Promise<void> {
  try {
    await lstat(path);
  } catch (err) {
    throw fsError(err, path);
  }
  try {
    // rename() replaces an existing destination silently, so it is checked first. lstat, so a
    // dangling link there still counts as taken; rename also moves a link itself, never its target.
    const taken = await lstat(to).then(
      () => true,
      (err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') return false;
        throw err;
      },
    );
    if (taken) throw new HostFileError('exists', `already exists: ${to}`);
    await rename(path, to);
  } catch (err) {
    if (err instanceof HostFileError) throw err;
    if ((err as NodeJS.ErrnoException).code === 'EXDEV') {
      throw new HostFileError('internal', `cannot move across filesystems: ${path} to ${to}`);
    }
    throw fsError(err, to);
  }
}

/** One file, one link or one empty directory. */
export async function remove(path: string): Promise<void> {
  try {
    if ((await lstat(path)).isDirectory()) await rmdir(path);
    else await unlink(path);
  } catch (err) {
    throw fsError(err, path);
  }
}

export async function tail(path: string, tailBytes: number): Promise<FileRead> {
  const info = await statOrThrow(path);
  if (!info.isFile()) throw new HostFileError('not_a_file', `not a file: ${path}`);
  const start = Math.max(0, info.size - tailBytes);
  let bytes: Buffer;
  try {
    const fh = await open(path, 'r');
    try {
      const buf = Buffer.alloc(info.size - start);
      const { bytesRead } = await fh.read(buf, 0, buf.length, start);
      bytes = buf.subarray(0, bytesRead);
    } finally {
      await fh.close();
    }
  } catch (err) {
    throw fsError(err, path);
  }
  // Start on a line boundary so a cut mid-line (or mid-character) is dropped.
  if (start > 0) {
    const nl = bytes.indexOf(0x0a);
    bytes = nl === -1 ? Buffer.alloc(0) : bytes.subarray(nl + 1);
  }
  return { path, content: bytes.toString('utf8'), size: info.size, version: contentVersion(bytes) };
}
