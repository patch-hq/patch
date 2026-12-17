// Makes each account's database one self-contained file before the folder is hashed and pulled. A file
// that is read while its write-ahead log still holds committed pages is a copy that has lost them.

import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ACCOUNTS_DIR } from '../account-data.js';
import { DatabaseSync } from '../db/sqlite.js';
import { DATABASE_FILE } from '../store.js';

/** Folds the log into the database and leaves no log behind. The server opens the file in WAL mode again on start. */
export function sealDatabase(path: string): void {
  const db = new DatabaseSync(path);
  try {
    const [check] = db.prepare('PRAGMA quick_check(1)').all() as Array<{ quick_check: string }>;
    if (check?.quick_check !== 'ok')
      throw new Error(`${path} failed its integrity check: ${check?.quick_check}`);
    db.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode = DELETE;');
  } finally {
    db.close();
  }
}

/** Seals every account database under the data folder. */
export function sealDatabases(dataDir: string): void {
  const accounts = join(dataDir, ACCOUNTS_DIR);
  if (!existsSync(accounts)) return;
  for (const folder of readdirSync(accounts)) {
    const file = join(accounts, folder, DATABASE_FILE);
    if (existsSync(file)) sealDatabase(file);
  }
}
