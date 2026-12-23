// Brings a database up to the newest schema: an empty one is built in one step, an existing one is taken forward
// one migration per transaction, recording `user_version` with it.

import type { Schema } from './schema.js';
import type { Sqlite } from './sqlite.js';

export function userVersion(db: Sqlite): number {
  return Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
}

/** Where each table lives in the file; a table that was rebuilt or dropped has moved or gone. */
function tablePages(db: Sqlite): Map<string, number> {
  const rows = db.prepare("SELECT name, rootpage FROM sqlite_schema WHERE type = 'table'").all();
  return new Map(rows.map((r) => [String(r.name), Number(r.rootpage)]));
}

function inTransaction(db: Sqlite, work: () => void): void {
  db.exec('BEGIN IMMEDIATE');
  try {
    work();
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** Why this build cannot open a database at `version` (0 is a new one), or null when it can. */
export function schemaProblem(version: number, schema: Schema): string | null {
  const newest = schema.migrations.at(-1)?.version ?? schema.baselineVersion;
  if (version > newest) return `database is at schema ${version}, this build only knows ${newest}`;
  if (version !== 0 && version < schema.oldestVersion) {
    return `database is at schema ${version}, this build can only upgrade from ${schema.oldestVersion}`;
  }
  return null;
}

export function migrate(db: Sqlite, schema: Schema): void {
  let current = userVersion(db);
  const problem = schemaProblem(current, schema);
  if (problem) throw new Error(problem);
  if (current === 0) {
    inTransaction(db, () => {
      schema.baseline(db);
      db.exec(`PRAGMA user_version = ${schema.baselineVersion}`);
    });
    current = schema.baselineVersion;
  }
  for (const migration of schema.migrations.filter((m) => m.version > current)) {
    const before = tablePages(db);
    inTransaction(db, () => {
      migration.up(db);
      const after = tablePages(db);
      for (const [name, page] of before) {
        if (after.get(name) !== page && !migration.drops?.includes(name)) {
          throw new Error(`migration ${migration.version} rewrote table ${name}`);
        }
      }
      db.exec(`PRAGMA user_version = ${migration.version}`);
    });
  }
}
