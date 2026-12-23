// `node:sqlite`, loaded the way the search index loads it: Vite 5 does not know the module is built in
// and strips the prefix from a static import, so every test runner would fail to resolve it.

export const { DatabaseSync } = process.getBuiltinModule(
  'node:sqlite',
) as typeof import('node:sqlite');
export type Sqlite = InstanceType<typeof DatabaseSync>;

import { existsSync, statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { indexedText } from './search-text.js';

/** The write-ahead log is cut back to this size after a checkpoint, so one burst never leaves it large. */
const JOURNAL_SIZE_LIMIT = 64 * 1024 * 1024;
const BUSY_TIMEOUT_MS = 5000;

/**
 * The writer owns checkpointing (after each batch), so SQLite's own auto-checkpoint is off. `FULL` syncs the
 * log at every commit, and a batch is one commit, so a resolved write has reached the disk.
 */
export function openWriter(path: string): Sqlite {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA wal_autocheckpoint = 0;
    PRAGMA journal_size_limit = ${JOURNAL_SIZE_LIMIT};
    PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};
  `);
  db.function('patch_indexed_text', { deterministic: true }, (content) =>
    indexedText(String(content)),
  );
  return db;
}

export function openReader(path: string): Sqlite {
  const db = new DatabaseSync(path, { readOnly: true });
  db.exec(`PRAGMA query_only = ON; PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`);
  return db;
}

/**
 * A look at a database another process may be using, changing none of its files (even a plain
 * read-only open makes `-wal`/`-shm`). With nothing in the log the main file is the whole database;
 * otherwise the log is read through the existing `-shm`, and without one this throws.
 * `immutable=1` takes no locks: safe beside a live writer only for the header version.
 */
export function openUntouched(path: string): Sqlite {
  const log = `${path}-wal`;
  const inLog = existsSync(log) && statSync(log).size > 0;
  if (inLog && !existsSync(`${path}-shm`)) {
    throw new Error(
      `${path} has changes in its log and no index of them, so it cannot be read without being changed: start the server that last used it so it settles them`,
    );
  }
  const url = pathToFileURL(path);
  url.search = inLog ? 'mode=ro&readonly_shm=1' : 'mode=ro&immutable=1';
  return new DatabaseSync(url.href, { readOnly: true });
}
