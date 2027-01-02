import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach } from 'vitest';
import { migrate } from '../../src/db/migrate.js';
import { opNamed } from '../../src/db/registry.js';
import { SCHEMA } from '../../src/db/schema.js';
import { openWriter, type Sqlite } from '../../src/db/sqlite.js';
import { Tx } from '../../src/db/tx.js';

export interface TempDir {
  path: string;
  file(name?: string): string;
}

export function useTempDir(): TempDir {
  const dir = { path: '', file: (name = 'patch.db') => join(dir.path, name) };
  beforeEach(() => {
    dir.path = mkdtempSync(join(tmpdir(), 'patch-db-'));
  });
  afterEach(() => rmSync(dir.path, { recursive: true, force: true }));
  return dir;
}

export function migratedDb(path: string): Sqlite {
  const db = openWriter(path);
  migrate(db, SCHEMA);
  return db;
}

/** Runs a registered op in this thread, as the writer would, outside any batch. */
export function callOp(db: Sqlite, op: string, params: unknown): unknown {
  return (opNamed(op) as (tx: Tx, params: unknown) => unknown)(new Tx(db), params);
}

/** A schema version no build has reached yet. */
export const NEWER_VERSION = SCHEMA.migrations.at(-1)!.version + 1;
