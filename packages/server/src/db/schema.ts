// The database's schema: `baseline` builds the current one in a single step on an empty database, and later
// changes are ordered migrations from it. A migration adds or drops tables, columns and indexes, and may run a
// bounded, batched backfill. It never rewrites a table: `migrate` refuses one that does.

import { RESERVED_SPECIAL_THREAD_IDS } from '@patch/wire';
import { INDEXED_SORTS, primary } from '../roster-keys.js';
import type { Sqlite } from './sqlite.js';

export interface Migration {
  version: number;
  up(db: Sqlite): void;
  /** Tables the migration drops; any other table it moves or removes is refused. */
  drops?: string[];
}

export interface Schema {
  /** The version `baseline` leaves a new database at. */
  baselineVersion: number;
  baseline(db: Sqlite): void;
  /** The oldest existing database `migrations` can bring up to date. */
  oldestVersion: number;
  /** In order, each taking the database one version on. */
  migrations: Migration[];
}

const SORT_INDEX_NAMES = INDEXED_SORTS.flatMap((by) =>
  (['desc', 'asc'] as const).map((dir) => ({ by, dir, name: `chats_by_${by}_${dir}` })),
);

/** The indexes that lead with a chat's `state`: an index for each way a roster section is sorted, so any page of any section is a read of the index in order. */
const STATE_INDEXES = `
  ${SORT_INDEX_NAMES.map(({ by, dir, name }) => {
    const keys = primary(by, dir).map((k) => `${k.sql} ${k.dir.toUpperCase()}`);
    return `CREATE INDEX ${name} ON chats (state, ${keys.join(', ')}, chat_id);`;
  }).join('\n  ')}
  CREATE INDEX chats_pinned ON chats (state, pinned_at DESC) WHERE pinned = 1;
  CREATE INDEX chats_by_folder_state ON chats (folder, state, last_updated DESC);
`;
const STATE_INDEX_NAMES = [
  ...SORT_INDEX_NAMES.map((i) => i.name),
  'chats_pinned',
  'chats_by_folder_state',
];

/** Which roster section a chat is in; a subagent is in none, so no list, count or search reaches it. */
const STATE_COLUMN = `state TEXT GENERATED ALWAYS AS (CASE
      WHEN chat_id IN (${[...RESERVED_SPECIAL_THREAD_IDS].map((id) => `'${id}'`).join(', ')}) THEN 'special'
      WHEN json_extract(row_json, '$.subagentOf') IS NOT NULL THEN 'subagent'
      WHEN json_extract(row_json, '$.status') = 'deleted' THEN 'deleted'
      WHEN json_extract(row_json, '$.status') = 'archived' THEN 'archived'
      WHEN json_extract(row_json, '$.hidden') AND json_extract(row_json, '$.status') = 'active' THEN 'hidden'
      ELSE 'normal' END) VIRTUAL`;

const CHATS = `
  CREATE TABLE chats (
    chat_id TEXT PRIMARY KEY,
    row_json TEXT NOT NULL,
    host_id TEXT GENERATED ALWAYS AS (json_extract(row_json, '$.hostId')) VIRTUAL,
    folder TEXT GENERATED ALWAYS AS (json_extract(row_json, '$.folder')) VIRTUAL,
    status TEXT GENERATED ALWAYS AS (json_extract(row_json, '$.status')) VIRTUAL,
    hidden INTEGER GENERATED ALWAYS AS (json_extract(row_json, '$.hidden')) VIRTUAL,
    pinned INTEGER GENERATED ALWAYS AS (json_extract(row_json, '$.pinned')) VIRTUAL,
    pinned_at INTEGER GENERATED ALWAYS AS (json_extract(row_json, '$.pinnedAt')) VIRTUAL,
    last_updated INTEGER GENERATED ALWAYS AS (json_extract(row_json, '$.lastUpdated')) VIRTUAL,
    last_user_activity INTEGER GENERATED ALWAYS AS (json_extract(row_json, '$.lastUserActivity')) VIRTUAL,
    snoozed_until INTEGER GENERATED ALWAYS AS (json_extract(row_json, '$.snoozedUntil')) VIRTUAL,
    snooze_shown INTEGER GENERATED ALWAYS AS (json_extract(row_json, '$.snoozeShown')) VIRTUAL,
    job_id TEXT GENERATED ALWAYS AS (json_extract(row_json, '$.jobId')) VIRTUAL,
    created_at INTEGER GENERATED ALWAYS AS (json_extract(row_json, '$.createdAt')) VIRTUAL,
    archived_at INTEGER GENERATED ALWAYS AS (json_extract(row_json, '$.archivedAt')) VIRTUAL,
    deleted_at INTEGER GENERATED ALWAYS AS (json_extract(row_json, '$.deletedAt')) VIRTUAL,
    message_count INTEGER GENERATED ALWAYS AS (json_extract(row_json, '$.messageCount')) VIRTUAL,
    name_key TEXT GENERATED ALWAYS AS (lower(json_extract(row_json, '$.name'))) VIRTUAL,
    project_key TEXT GENERATED ALWAYS AS (json_extract(row_json, '$.projectKey')) VIRTUAL,
    chat_state TEXT GENERATED ALWAYS AS (json_extract(row_json, '$.chatStatus.state')) VIRTUAL,
    feed_pos INTEGER GENERATED ALWAYS AS (json_extract(row_json, '$.feedPos')) VIRTUAL,
    spawn_local_id TEXT GENERATED ALWAYS AS (json_extract(row_json, '$.spawnLocalId')) VIRTUAL,
    ${STATE_COLUMN}
  );
  CREATE INDEX chats_by_activity ON chats (hidden, last_user_activity);
  CREATE INDEX chats_by_folder ON chats (folder, last_user_activity DESC, chat_id);
  CREATE INDEX chats_by_folder_updated ON chats (folder, last_updated DESC, chat_id);
  CREATE INDEX chats_by_host ON chats (host_id, last_user_activity);
  CREATE INDEX chats_by_job ON chats (job_id, last_updated DESC, chat_id);
  CREATE INDEX chats_by_job_activity ON chats (job_id, last_user_activity DESC, chat_id);
  ${STATE_INDEXES}
  CREATE INDEX chats_by_feed ON chats (feed_pos) WHERE feed_pos IS NOT NULL;
  CREATE UNIQUE INDEX chats_by_spawn_local_id ON chats (spawn_local_id) WHERE spawn_local_id IS NOT NULL;
  CREATE INDEX chats_busy_on_host ON chats (host_id, chat_id) WHERE chat_state IS NOT 'idle';
  CREATE INDEX chats_by_host_updated ON chats (host_id, last_updated DESC, chat_id);
`;

const CHATS_FTS = `
  CREATE VIRTUAL TABLE chats_fts USING fts5(
    chat_id, name, preview, status_summary, content = '', contentless_delete = 1, tokenize = 'trigram'
  );
  CREATE TRIGGER chats_fts_insert AFTER INSERT ON chats BEGIN
    INSERT INTO chats_fts (rowid, chat_id, name, preview, status_summary) VALUES (
      new.rowid,
      new.chat_id,
      json_extract(new.row_json, '$.name'),
      json_extract(new.row_json, '$.preview'),
      json_extract(new.row_json, '$.statusSummary')
    );
  END;
  CREATE TRIGGER chats_fts_update AFTER UPDATE OF row_json ON chats BEGIN
    DELETE FROM chats_fts WHERE rowid = old.rowid;
    INSERT INTO chats_fts (rowid, chat_id, name, preview, status_summary) VALUES (
      new.rowid,
      new.chat_id,
      json_extract(new.row_json, '$.name'),
      json_extract(new.row_json, '$.preview'),
      json_extract(new.row_json, '$.statusSummary')
    );
  END;
  CREATE TRIGGER chats_fts_delete AFTER DELETE ON chats BEGIN
    DELETE FROM chats_fts WHERE rowid = old.rowid;
  END;
`;

const EVENTS = `
  CREATE TABLE events (
    chat_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    branch TEXT NOT NULL,
    type TEXT NOT NULL,
    ts INTEGER,
    fmt INTEGER NOT NULL,
    body TEXT NOT NULL,
    blob_sha TEXT,
    PRIMARY KEY (chat_id, seq)
  ) WITHOUT ROWID;
  CREATE INDEX events_by_type ON events (chat_id, type, seq);
  CREATE INDEX events_by_blob ON events (blob_sha) WHERE blob_sha IS NOT NULL;

  CREATE TABLE side (
    chat_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    key TEXT NOT NULL,
    json TEXT NOT NULL,
    PRIMARY KEY (chat_id, kind, key)
  ) WITHOUT ROWID;
`;

/**
 * The text is stored once, in `events.body`; the index keeps trigrams and `msg_key` says whose they are.
 * `patch_indexed_text` is registered on every writing connection (`openWriter`).
 */
const INDEXED_TEXT = "patch_indexed_text(json_extract(new.body, '$.content'))";

const IS_MESSAGE = `new.type = 'chat.message'
      AND json_extract(new.body, '$.role') IN ('user', 'assistant')
      AND json_type(new.body, '$.content') = 'text'`;

const INDEX_MESSAGE = `
    INSERT INTO msg_key (chat_id, seq, role, ts)
      SELECT new.chat_id, new.seq, json_extract(new.body, '$.role'), new.ts
      WHERE ${IS_MESSAGE} AND length(${INDEXED_TEXT}) > 0;
    INSERT INTO msg_fts (rowid, text)
      SELECT rowid, ${INDEXED_TEXT} FROM msg_key
      WHERE chat_id = new.chat_id AND seq = new.seq AND ${IS_MESSAGE};`;

const UNINDEX_MESSAGE = `
    DELETE FROM msg_fts WHERE rowid IN (SELECT rowid FROM msg_key WHERE chat_id = old.chat_id AND seq = old.seq);
    DELETE FROM msg_key WHERE chat_id = old.chat_id AND seq = old.seq;`;

const MESSAGE_TABLES = `
  CREATE TABLE msg_key (
    rowid INTEGER PRIMARY KEY,
    chat_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    role TEXT NOT NULL,
    ts INTEGER
  );
  CREATE UNIQUE INDEX msg_key_by_event ON msg_key (chat_id, seq);
  CREATE INDEX msg_key_by_role_ts ON msg_key (role, ts);
  CREATE VIRTUAL TABLE msg_fts USING fts5(text, content = '', contentless_delete = 1, tokenize = 'trigram');
`;

/** The triggers that keep `msg_key` and `msg_fts` in step with `events`. */
const MESSAGE_TRIGGERS = `
  CREATE TRIGGER msg_index AFTER INSERT ON events BEGIN${INDEX_MESSAGE}
  END;
  CREATE TRIGGER msg_reindex AFTER UPDATE OF type, body, ts ON events BEGIN${UNINDEX_MESSAGE}${INDEX_MESSAGE}
  END;
  CREATE TRIGGER msg_unindex AFTER DELETE ON events BEGIN${UNINDEX_MESSAGE}
  END;
`;

/**
 * Every chat names its main branch: a row that has none gets the root, and a question that names no branch is on
 * the one the entry before it was, or the root when it has none. Rows and questions that already name theirs are left.
 */
const ROOT_BRANCHES = `
  UPDATE chats SET row_json = json_set(
    row_json,
    '$.activeBranchId', chat_id || '-b0',
    '$.branches', json_array(json_object(
      'branchId', chat_id || '-b0', 'parentBranchId', NULL, 'forkFromSeq', NULL, 'label', 'main',
      'createdAt', COALESCE(created_at, last_updated, 0)
    ))
  ) WHERE json_extract(row_json, '$.activeBranchId') IS NULL
    OR json_array_length(row_json, '$.branches') = 0;
  UPDATE side SET json = json_set(json, '$.branchId', COALESCE(NULLIF((
    SELECT e.branch FROM events AS e
    WHERE e.chat_id = side.chat_id AND e.seq < json_extract(side.json, '$.request.seq')
    ORDER BY e.seq DESC LIMIT 1
  ), ''), chat_id || '-b0'))
  WHERE kind = 'q' AND json_extract(json, '$.branchId') IS NULL;
`;

/** The open asks the user has been told of, by chat; re-derived from the chats' own status when a row is missing. */
const NEEDS_YOU = `
  CREATE TABLE needs_you (
    chat_id TEXT PRIMARY KEY,
    asks TEXT NOT NULL,
    pushed_at INTEGER
  ) WITHOUT ROWID;
`;

/** The rounds of work in the chats of connected apps' items (spec/01 § Reading chats over A2A). `through` is set once one has ended. */
const APP_TASKS = `
  CREATE TABLE app_tasks (
    task_id TEXT PRIMARY KEY,
    app_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    chat_id TEXT NOT NULL,
    round INTEGER NOT NULL,
    state TEXT NOT NULL,
    ended TEXT,
    reason TEXT,
    offline INTEGER NOT NULL,
    after_turn TEXT,
    after_seq INTEGER NOT NULL,
    after_at INTEGER NOT NULL,
    last_turn TEXT,
    through INTEGER,
    said INTEGER,
    status_at INTEGER NOT NULL
  ) WITHOUT ROWID;
  CREATE UNIQUE INDEX app_tasks_by_item ON app_tasks (app_id, item_id, round);
  CREATE INDEX app_tasks_by_time ON app_tasks (app_id, status_at, task_id);
  CREATE INDEX app_tasks_by_state ON app_tasks (app_id, state, status_at, task_id);
  CREATE INDEX app_tasks_by_chat ON app_tasks (app_id, chat_id, status_at, task_id);
`;

const A2A_PUSH = `
  CREATE TABLE a2a_push (
    app_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    config_id TEXT NOT NULL,
    sealed TEXT NOT NULL,
    owed INTEGER NOT NULL,
    PRIMARY KEY (task_id, config_id)
  ) WITHOUT ROWID;
  CREATE INDEX a2a_push_owed ON a2a_push (task_id) WHERE owed > 0;
`;

export const SCHEMA: Schema = {
  baselineVersion: 6,
  oldestVersion: 3,
  baseline: (db) => db.exec(CHATS + CHATS_FTS + EVENTS + MESSAGE_TABLES + MESSAGE_TRIGGERS),
  migrations: [
    { version: 4, up: (db) => db.exec(ROOT_BRANCHES) },
    {
      version: 5,
      drops: ['import_files', 'import_state', 'export_baseline'],
      up: (db) =>
        db.exec(`
          DROP TABLE import_files;
          DROP TABLE import_state;
          DROP TABLE export_baseline;
        `),
    },
    {
      // A subagent's row is in no section. The column is rebuilt, which the indexes on it must be dropped for.
      version: 6,
      up: (db) =>
        db.exec(`
          ${STATE_INDEX_NAMES.map((name) => `DROP INDEX ${name};`).join('\n          ')}
          ALTER TABLE chats DROP COLUMN state;
          ALTER TABLE chats ADD COLUMN ${STATE_COLUMN};
          ${STATE_INDEXES}
        `),
    },
    { version: 7, up: (db) => db.exec(NEEDS_YOU) },
    { version: 8, up: (db) => db.exec('ALTER TABLE needs_you DROP COLUMN pushed_at') },
    { version: 9, up: (db) => db.exec(APP_TASKS) },
    { version: 10, up: (db) => db.exec('ALTER TABLE app_tasks ADD COLUMN result TEXT') },
    { version: 11, up: (db) => db.exec(A2A_PUSH) },
  ],
};
