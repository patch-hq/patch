// `node:sqlite`, loaded the way the search index loads it: Vite 5 does not know the module is built in
// and strips the prefix from a static import, so every test runner would fail to resolve it.

export const { DatabaseSync } = process.getBuiltinModule(
  'node:sqlite',
) as typeof import('node:sqlite');
export type Sqlite = InstanceType<typeof DatabaseSync>;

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
