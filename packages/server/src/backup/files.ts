// The work that must not run on the main thread: reading a whole snapshot to check and hash it, and copying
// the blobs it needs. It runs in `db/backup-worker.ts`, which is a thread of its own.

import { createHash } from 'node:crypto';
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync,
  renameSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from '../db/sqlite.js';

const READ_CHUNK = 4 * 1024 * 1024;
const PARTIAL = '.partial';

export function sha256File(path: string): string {
  const hash = createHash('sha256');
  const buffer = Buffer.alloc(READ_CHUNK);
  const fd = openSync(path, 'r');
  try {
    let n: number;
    while ((n = readSync(fd, buffer, 0, READ_CHUNK, null)) > 0) hash.update(buffer.subarray(0, n));
  } finally {
    closeSync(fd);
  }
  return hash.digest('hex');
}

/** One consistent copy of the database as of a single read snapshot. Writers carry on and are not waited for. */
export function copyDatabase(source: string, dest: string): void {
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    db.prepare('VACUUM INTO ?').run(dest);
  } finally {
    db.close();
  }
}

/** Throws with what SQLite found unless the file passes its own integrity check. */
export function assertIntact(path: string): void {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const rows = db.prepare('PRAGMA integrity_check').all() as { integrity_check: string }[];
    const found = rows.map((r) => r.integrity_check);
    if (found.length !== 1 || found[0] !== 'ok') {
      throw new Error(`snapshot failed integrity_check: ${found.slice(0, 5).join('; ')}`);
    }
  } finally {
    db.close();
  }
}

export interface BlobCopy {
  count: number;
  newestMs: number;
}

/**
 * Copies the blobs `to` does not have yet. A blob never changes once written, so a name that is already
 * there is the same bytes. `since` is the newest time already recorded, carried forward.
 */
export function copyNewBlobs(from: string, to: string, since: number): BlobCopy {
  let count = 0;
  let newestMs = since;
  mkdirSync(to, { recursive: true });
  if (!existsSync(from)) return { count, newestMs };
  for (const shard of readdirSync(from, { withFileTypes: true })) {
    if (!shard.isDirectory()) continue;
    const target = join(to, shard.name);
    mkdirSync(target, { recursive: true });
    const have = new Set(readdirSync(target).filter((n) => !n.endsWith(PARTIAL)));
    for (const name of readdirSync(join(from, shard.name))) {
      if (!have.has(name)) {
        const source = join(from, shard.name, name);
        copyFileSync(source, join(target, name + PARTIAL));
        renameSync(join(target, name + PARTIAL), join(target, name));
        newestMs = Math.max(newestMs, statSync(source).mtimeMs);
        have.add(name);
      }
    }
    count += have.size;
  }
  return { count, newestMs };
}
