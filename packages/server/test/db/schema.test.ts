import { describe, expect, it } from 'vitest';
import { migrate } from '../../src/db/migrate.js';
import { SCHEMA, type Migration } from '../../src/db/schema.js';
import { openWriter } from '../../src/db/sqlite.js';
import { fixture } from './fixture.js';
import { callOp, migratedDb, NEWER_VERSION, useTempDir } from './helpers.js';

const dir = useTempDir();
const CURRENT = SCHEMA.migrations.at(-1)!.version;
const withMigration = (migration: Migration) => ({
  ...SCHEMA,
  migrations: [...SCHEMA.migrations, migration],
});
const message = (seq: number, content: unknown, role = 'user') => ({
  chatId: 'c',
  seq,
  body: { type: 'chat.message', role, content },
});
const hits = (db: ReturnType<typeof migratedDb>, term: string) =>
  callOp(db, fixture.messageHits, { term, limit: 10 }) as { chat_id: string; seq: number }[];

describe('migrate', () => {
  it('creates the schema and records its version', () => {
    const db = migratedDb(dir.file());
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: CURRENT });
    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all();
    expect(tables.map((t) => t.name)).toEqual(
      expect.arrayContaining(['chats', 'events', 'side', 'msg_key', 'msg_fts', 'chats_fts']),
    );
  });

  it('runs nothing the second time', () => {
    const db = migratedDb(dir.file());
    migrate(db, SCHEMA);
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: CURRENT });
  });

  it('refuses a database from a newer build', () => {
    const db = migratedDb(dir.file());
    db.exec(`PRAGMA user_version = ${NEWER_VERSION}`);
    expect(() => migrate(db, SCHEMA)).toThrow(`schema ${NEWER_VERSION}`);
  });

  it('adds a column, an index and a batched backfill to a populated table without moving it', () => {
    const db = migratedDb(dir.file());
    callOp(db, fixture.append, [message(0, 'a'), message(1, 'b')]);
    const next: Migration = {
      version: CURRENT + 1,
      up: (d) => {
        d.exec('ALTER TABLE events ADD COLUMN size INTEGER');
        d.exec('CREATE INDEX events_by_size ON events (size)');
        d.exec("UPDATE events SET size = length(body) WHERE chat_id = 'c' AND seq < 1000");
      },
    };
    migrate(db, withMigration(next));
    expect(db.prepare('SELECT count(*) AS n FROM events WHERE size > 0').get()).toEqual({ n: 2 });
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: CURRENT + 1 });
  });

  it.each([
    [
      'rebuilds',
      'CREATE TABLE e2 AS SELECT * FROM events; DROP TABLE events; ALTER TABLE e2 RENAME TO events',
    ],
    ['drops', 'DROP TABLE side'],
  ])('refuses a migration that %s a table, and leaves the database as it was', (_, sql) => {
    const db = migratedDb(dir.file());
    const bad: Migration = { version: CURRENT + 1, up: (d) => d.exec(sql) };
    expect(() => migrate(db, withMigration(bad))).toThrow('rewrote table');
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: CURRENT });
    expect(db.prepare('SELECT count(*) AS n FROM side').get()).toEqual({ n: 0 });
  });

  it('upgrades a database from the schema before the baseline by dropping the import tables', () => {
    const db = openWriter(dir.file());
    SCHEMA.baseline(db);
    db.exec(`
      CREATE TABLE import_files (file TEXT PRIMARY KEY);
      CREATE TABLE import_state (name TEXT PRIMARY KEY);
      CREATE TABLE export_baseline (chat_id TEXT PRIMARY KEY);
      PRAGMA user_version = 3;
    `);
    migrate(db, SCHEMA);
    const names = db
      .prepare("SELECT name FROM sqlite_schema WHERE type = 'table'")
      .all()
      .map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['chats', 'events']));
    for (const gone of ['import_files', 'import_state', 'export_baseline'])
      expect(names).not.toContain(gone);
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: CURRENT });
  });

  it('refuses a database older than the oldest it can upgrade', () => {
    const db = openWriter(dir.file());
    db.exec('PRAGMA user_version = 2');
    expect(() => migrate(db, SCHEMA)).toThrow('can only upgrade from 3');
  });
});

describe('chats', () => {
  const row = (over: Record<string, unknown>) => ({
    name: 'Plan',
    preview: 'first words',
    statusSummary: 'waiting',
    hostId: 'h1',
    folder: '/a',
    status: 'active',
    hidden: false,
    pinned: true,
    lastUpdated: 5,
    lastUserActivity: 7,
    snoozedUntil: null,
    jobId: null,
    ...over,
  });

  it('exposes the roster columns from row_json', () => {
    const db = migratedDb(dir.file());
    callOp(db, fixture.upsertChat, { chatId: 'c1', row: row({ jobId: 'j', snoozedUntil: 99 }) });
    expect(
      db
        .prepare(
          'SELECT host_id, folder, status, hidden, pinned, last_updated, last_user_activity, snoozed_until, job_id FROM chats',
        )
        .get(),
    ).toEqual({
      host_id: 'h1',
      folder: '/a',
      status: 'active',
      hidden: 0,
      pinned: 1,
      last_updated: 5,
      last_user_activity: 7,
      snoozed_until: 99,
      job_id: 'j',
    });
  });

  it('answers the roster queries in activity order, with snooze decided by the query', () => {
    const db = migratedDb(dir.file());
    callOp(db, fixture.upsertChat, { chatId: 'old', row: row({ lastUserActivity: 1 }) });
    callOp(db, fixture.upsertChat, {
      chatId: 'new',
      row: row({ lastUserActivity: 9, snoozedUntil: 50 }),
    });
    callOp(db, fixture.upsertChat, { chatId: 'gone', row: row({ hidden: true }) });
    expect(callOp(db, fixture.roster, { limit: 10 })).toEqual([
      { chat_id: 'new' },
      { chat_id: 'old' },
    ]);
    expect(callOp(db, fixture.snoozed, { now: 10, limit: 10 })).toEqual([{ chat_id: 'new' }]);
    expect(callOp(db, fixture.snoozed, { now: 60, limit: 10 })).toEqual([]);
    expect(callOp(db, fixture.byFolder, { folder: '/a', limit: 1 })).toEqual([{ chat_id: 'new' }]);
  });

  it('keeps chats_fts in step through update and delete', () => {
    const db = migratedDb(dir.file());
    const find = (term: string) => callOp(db, fixture.chatHits, { term, limit: 10 });
    callOp(db, fixture.upsertChat, { chatId: 'c1', row: row({ name: 'Quarterly budget' }) });
    expect(find('budget')).toHaveLength(1);
    expect(find('waiting')).toHaveLength(1);
    callOp(db, fixture.upsertChat, { chatId: 'c1', row: row({ name: 'Holiday plans' }) });
    expect(find('budget')).toHaveLength(0);
    expect(find('holiday')).toHaveLength(1);
    db.exec("DELETE FROM chats WHERE chat_id = 'c1'");
    expect(find('holiday')).toHaveLength(0);
  });
});

describe('events', () => {
  it('rejects a second event at the same seq', () => {
    const db = migratedDb(dir.file());
    callOp(db, fixture.append, [message(0, 'a')]);
    expect(() => callOp(db, fixture.append, [message(0, 'b')])).toThrow(/UNIQUE|PRIMARY/);
  });

  it('pages backwards from a seq and finds the latest of a type', () => {
    const db = migratedDb(dir.file());
    callOp(
      db,
      fixture.append,
      [0, 1, 2, 3].map((seq) => ({ chatId: 'c', seq, type: seq % 2 ? 'a' : 'b' })),
    );
    const page = callOp(db, fixture.page, { chatId: 'c', before: 3, limit: 2 }) as {
      seq: number;
    }[];
    expect(page.map((e) => e.seq)).toEqual([2, 1]);
    expect(callOp(db, fixture.latestOfType, { chatId: 'c', type: 'a', limit: 1 })).toEqual([
      { seq: 3 },
    ]);
  });
});

describe('message search', () => {
  it('indexes user and assistant text once, collapsed, and finds it by fragment', () => {
    const db = migratedDb(dir.file());
    callOp(db, fixture.append, [
      message(0, 'Please plan the\n\n    quarterly   budget'),
      message(1, 'Done, here is the draft', 'assistant'),
      message(2, 'a system note about budget', 'system'),
    ]);
    expect(hits(db, '"the quarterly budget"')).toEqual([{ chat_id: 'c', seq: 0 }]);
    expect(hits(db, 'draft')).toEqual([{ chat_id: 'c', seq: 1 }]);
    expect(hits(db, 'system')).toEqual([]);
    expect(db.prepare('SELECT role, ts FROM msg_key ORDER BY seq').all()).toEqual([
      { role: 'user', ts: 1000 },
      { role: 'assistant', ts: 1001 },
    ]);
  });

  it('skips blank text, non-text content and other event types', () => {
    const db = migratedDb(dir.file());
    callOp(db, fixture.append, [
      message(0, ' \n '),
      message(1, { parts: ['x'] }),
      { chatId: 'c', seq: 2, type: 'tool.call', body: { role: 'user', content: 'findme' } },
    ]);
    expect(db.prepare('SELECT count(*) AS n FROM msg_key').get()).toEqual({ n: 0 });
  });

  it('indexes only the first 20,000 characters', () => {
    const db = migratedDb(dir.file());
    callOp(db, fixture.append, [message(0, `${'a'.repeat(20_000)} tailword`)]);
    expect(hits(db, 'tailword')).toEqual([]);
    expect(hits(db, 'aaaa')).toHaveLength(1);
  });

  it('forgets a message when its event is deleted', () => {
    const db = migratedDb(dir.file());
    callOp(db, fixture.append, [message(0, 'remember this')]);
    callOp(db, fixture.deleteEvent, { chatId: 'c', seq: 0 });
    expect(hits(db, 'remember')).toEqual([]);
    expect(db.prepare('SELECT count(*) AS n FROM msg_key').get()).toEqual({ n: 0 });
  });
});

describe('the migration that takes subagents out of every section', () => {
  it('moves an existing subagent row out of `normal` and keeps the indexes on `state`', () => {
    const db = openWriter(dir.file());
    SCHEMA.baseline(db);
    // The database as the build before had it: `state` knew nothing of a subagent.
    const indexes = db
      .prepare(
        "SELECT name, sql FROM sqlite_schema WHERE type = 'index' AND sql LIKE '%state%' AND name LIKE 'chats_%'",
      )
      .all();
    for (const { name } of indexes) db.exec(`DROP INDEX ${name}`);
    db.exec(`ALTER TABLE chats DROP COLUMN state;
      ALTER TABLE chats ADD COLUMN state TEXT GENERATED ALWAYS AS (CASE
        WHEN json_extract(row_json, '$.status') = 'deleted' THEN 'deleted' ELSE 'normal' END) VIRTUAL;
      PRAGMA user_version = 5;`);
    for (const { sql } of indexes) db.exec(String(sql));
    db.prepare('INSERT INTO chats (chat_id, row_json) VALUES (?, ?)').run(
      'kid',
      JSON.stringify({ status: 'active', subagentOf: 'parent' }),
    );
    const stateOf = () => db.prepare("SELECT state FROM chats WHERE chat_id = 'kid'").get();
    expect(stateOf()).toEqual({ state: 'normal' });
    migrate(db, SCHEMA);
    expect(stateOf()).toEqual({ state: 'subagent' });
    const after = db
      .prepare("SELECT name FROM sqlite_schema WHERE type = 'index' AND name LIKE 'chats_%'")
      .all()
      .map((r) => String(r.name));
    expect(after).toEqual(expect.arrayContaining(indexes.map((i) => String(i.name))));
  });
});
