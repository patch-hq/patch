// Brings a database up to the newest schema, one migration per transaction, recording `user_version` with it.

import type { Migration } from './schema.js';
import type { Sqlite } from './sqlite.js';

function userVersion(db: Sqlite): number {
  return Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
}

/** Where each table lives in the file; a table that was rebuilt or dropped has moved or gone. */
function tablePages(db: Sqlite): Map<string, number> {
  const rows = db.prepare("SELECT name, rootpage FROM sqlite_schema WHERE type = 'table'").all();
  return new Map(rows.map((r) => [String(r.name), Number(r.rootpage)]));
}

export function migrate(db: Sqlite, migrations: Migration[]): void {
  const newest = migrations.at(-1)?.version ?? 0;
  const current = userVersion(db);
  if (current > newest) {
    throw new Error(`database is at schema ${current}, this build only knows ${newest}`);
  }
  for (const migration of migrations.filter((m) => m.version > current)) {
    const before = tablePages(db);
    db.exec('BEGIN IMMEDIATE');
    try {
      migration.up(db);
      const after = tablePages(db);
      for (const [name, page] of before) {
        if (after.get(name) !== page) {
          throw new Error(`migration ${migration.version} rewrote table ${name}`);
        }
      }
      db.exec(`PRAGMA user_version = ${migration.version}`);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
}
