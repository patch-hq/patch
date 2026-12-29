// Node only (like loop-lag): what the server and the target host both read and write of a move on disk. The manifest of a frozen data folder: every file with its size, mode and
// sha256, and one root hash over all of them and over the settings that live
// outside the folder. The target checks each file as it lands and the whole at
// the end; the old server hands over only for a root it recognises.

import { createHash } from 'node:crypto';
import {
  closeSync,
  createReadStream,
  fsyncSync,
  openSync,
  renameSync,
  writeSync,
  type Dirent,
} from 'node:fs';
import { lstat, readdir, realpath } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import { z } from 'zod';
import { LOCAL_SOCKET } from './local-server.js';
import type { ServerMoveManifestEntry } from './server-move.js';

/** The move's own marker, never part of the copy. */
export const MARKER_FILE = 'server-move.json';
export const RECEIPT_FILE = 'move-receipt.json';

/** Write a file so a crash leaves the old content or the new, never part of either. */
export function writeDurably(path: string, data: string): void {
  const tmp = `${path}.${process.pid}.tmp`;
  const fd = openSync(tmp, 'w', 0o600);
  try {
    writeSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, path);
  const dir = openSync(dirname(path), 'r');
  try {
    fsyncSync(dir);
  } finally {
    closeSync(dir);
  }
}

/** The target's proof that the copy is whole, kept outside the data folder, beside it. */
export const Receipt = z
  .object({ moveId: z.string().min(1), rootHash: z.string().length(64) })
  .strict();
export type Receipt = z.infer<typeof Receipt>;
export const receiptPath = (dataDir: string): string => join(dirname(dataDir), RECEIPT_FILE);

/** The marker a copy carries until the server that starts from it finds its receipt. */
export const IncomingMarker = z
  .object({
    moveId: z.string().min(1),
    hosts: z.array(z.string()),
    role: z.literal('incoming'),
    state: z.literal('frozen'),
    rootHash: z.string().length(64),
    targetHostId: z.string().min(1),
    targetName: z.string().min(1),
    at: z.number().int(),
  })
  .strict();
export type IncomingMarker = z.infer<typeof IncomingMarker>;

export type ManifestEntry = ServerMoveManifestEntry;

const EMPTY_SHA = createHash('sha256').update('').digest('hex');
/** What is never carried: the marker is the move's own, and a socket is the old process's. */
const SKIPPED = new Set([MARKER_FILE, LOCAL_SOCKET]);
export const SKIP_AT_TOP = SKIPPED;
/** Files derived from the rest and rebuilt on the target, never carried, at any depth. */
export const DERIVED_FILE = /^search-index\.db(-wal|-shm)?$/;
/** Snapshots an earlier release's backups left in an account folder stay with the machine that took them. */
const ACCOUNT_BACKUPS = /^accounts\/[^/]+$/;
const skipped = (rel: string, name: string): boolean =>
  (rel === '' && SKIPPED.has(name)) ||
  DERIVED_FILE.test(name) ||
  (name === 'backups' && ACCOUNT_BACKUPS.test(rel));

export interface Manifest {
  entries: ManifestEntry[];
  rootHash: string;
  files: number;
  bytes: number;
}

export async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** One line per entry in path order, then the outside settings: the same text on both machines gives the same root. */
export function rootOf(entries: readonly ManifestEntry[], config: Record<string, string>): string {
  const hash = createHash('sha256');
  for (const e of entries) {
    hash.update(`${e.dir ? 'd' : 'f'}\0${e.path}\0${e.size}\0${e.mode & 0o777}\0${e.sha256}\n`);
  }
  const keys = Object.keys(config).sort();
  hash.update(`config\0${JSON.stringify(keys.map((k) => [k, config[k]]))}\n`);
  return hash.digest('hex');
}

export class UnmovableEntry extends Error {
  constructor(path: string, why: string) {
    super(`${path} cannot be moved: ${why}`);
    this.name = 'UnmovableEntry';
  }
}

/**
 * Walk the folder and hash everything in it. Entries are sorted by path. A link
 * that leads outside the folder, or any entry that is not a file or folder,
 * fails the walk by name; a link that stays inside is derived and not carried.
 */
export async function buildManifest(
  dataDir: string,
  config: Record<string, string>,
): Promise<Manifest> {
  const root = await realpath(dataDir);
  const entries: ManifestEntry[] = [];

  const walk = async (rel: string): Promise<boolean> => {
    const dir = join(root, rel);
    const names = (await readdir(dir, { withFileTypes: true })) as Dirent[];
    let any = false;
    for (const d of names) {
      const path = rel === '' ? d.name : `${rel}/${d.name}`;
      if (skipped(rel, d.name)) continue;
      const abs = join(root, path);
      const st = await lstat(abs);
      if (st.isSymbolicLink()) {
        const target = await realpath(abs).catch(() => {
          throw new UnmovableEntry(path, 'it is a link to something that is not there');
        });
        if (target !== root && !target.startsWith(root + sep)) {
          throw new UnmovableEntry(path, `it is a link to ${target}, outside the data folder`);
        }
        continue;
      }
      if (st.isDirectory()) {
        const before = entries.length;
        const nonEmpty = await walk(path);
        if (!nonEmpty && entries.length === before) {
          entries.push({ path, size: 0, sha256: EMPTY_SHA, mode: st.mode & 0o777, dir: true });
        }
        any = true;
      } else if (st.isFile()) {
        entries.push({ path, size: st.size, sha256: await sha256File(abs), mode: st.mode & 0o777 });
        any = true;
      } else {
        throw new UnmovableEntry(path, 'it is not a file or a folder');
      }
    }
    return any;
  };
  await walk('');
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const files = entries.filter((e) => e.dir !== true).length;
  const bytes = entries.reduce((n, e) => n + e.size, 0);
  return { entries, rootHash: rootOf(entries, config), files, bytes };
}
