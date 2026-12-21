// The database's schema, as ordered migrations. A migration adds tables, columns and indexes, and may run a
// bounded, batched backfill. It never rewrites a table: `migrate` refuses one that does.

import { RESERVED_SPECIAL_THREAD_IDS } from '@patch/wire';
import { INDEXED_SORTS, primary } from '../roster-keys.js';
import type { Sqlite } from './sqlite.js';

export interface Migration {
  version: number;
  up(db: Sqlite): void;
}

/** An index for each way a roster section is sorted, so any page of any section is a read of the index in order. */
const SORT_INDEXES = INDEXED_SORTS.flatMap((by) =>
  (['desc', 'asc'] as const).map((dir) => {
    const keys = primary(by, dir).map((k) => `${k.sql} ${k.dir.toUpperCase()}`);
    return `CREATE INDEX chats_by_${by}_${dir} ON chats (state, ${keys.join(', ')}, chat_id);`;
  }),
).join('\n  ');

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
    state TEXT GENERATED ALWAYS AS (CASE
      WHEN chat_id IN (${[...RESERVED_SPECIAL_THREAD_IDS].map((id) => `'${id}'`).join(', ')}) THEN 'special'
      WHEN json_extract(row_json, '$.status') = 'deleted' THEN 'deleted'
      WHEN json_extract(row_json, '$.status') = 'archived' THEN 'archived'
      WHEN json_extract(row_json, '$.hidden') AND json_extract(row_json, '$.status') = 'active' THEN 'hidden'
      ELSE 'normal' END) VIRTUAL
  );
  CREATE INDEX chats_by_activity ON chats (hidden, last_user_activity);
  CREATE INDEX chats_by_folder ON chats (folder, last_user_activity DESC, chat_id);
  CREATE INDEX chats_by_folder_updated ON chats (folder, last_updated DESC, chat_id);
  CREATE INDEX chats_by_host ON chats (host_id, last_user_activity);
  CREATE INDEX chats_by_job ON chats (job_id, last_updated DESC, chat_id);
  CREATE INDEX chats_by_job_activity ON chats (job_id, last_user_activity DESC, chat_id);
  CREATE INDEX chats_by_folder_state ON chats (folder, state, last_updated DESC);
  ${SORT_INDEXES}
  CREATE INDEX chats_pinned ON chats (state, pinned_at DESC) WHERE pinned = 1;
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

/** The triggers that keep `msg_key` and `msg_fts` in step with `events`. The import drops and recreates them. */
export const MESSAGE_TRIGGERS = `
  CREATE TRIGGER msg_index AFTER INSERT ON events BEGIN${INDEX_MESSAGE}
  END;
  CREATE TRIGGER msg_reindex AFTER UPDATE OF type, body, ts ON events BEGIN${UNINDEX_MESSAGE}${INDEX_MESSAGE}
  END;
  CREATE TRIGGER msg_unindex AFTER DELETE ON events BEGIN${UNINDEX_MESSAGE}
  END;
`;

export const DROP_MESSAGE_TRIGGERS = `
  DROP TRIGGER IF EXISTS msg_index;
  DROP TRIGGER IF EXISTS msg_reindex;
  DROP TRIGGER IF EXISTS msg_unindex;
`;

/**
 * The index of the messages already in `events` for the chats after `:after` up to `:upTo`, in one pass: what
 * the triggers would have built row by row. Run in ranges of chats so no one transaction holds the whole index.
 */
export const INDEX_MESSAGES_IN_RANGE = [
  `INSERT INTO msg_key (chat_id, seq, role, ts)
    SELECT chat_id, seq, json_extract(body, '$.role'), ts FROM events AS new
    WHERE chat_id > :after AND chat_id <= :upTo AND ${IS_MESSAGE} AND length(${INDEXED_TEXT}) > 0
    ORDER BY chat_id, seq`,
  `INSERT INTO msg_fts (rowid, text)
    SELECT k.rowid, patch_indexed_text(json_extract(new.body, '$.content'))
    FROM msg_key AS k JOIN events AS new ON new.chat_id = k.chat_id AND new.seq = k.seq
    WHERE k.chat_id > :after AND k.chat_id <= :upTo
    ORDER BY k.rowid`,
];

/** Empties the message index, so a build that stopped part way starts from nothing. */
export const CLEAR_MESSAGE_INDEX = `
  DELETE FROM msg_key;
  INSERT INTO msg_fts (msg_fts) VALUES ('delete-all');
`;

const MESSAGES = MESSAGE_TABLES + MESSAGE_TRIGGERS;

/** Where the one-off import from the old jsonl store has got to, so it can resume and so step 3 knows it finished. */
const IMPORT = `
  CREATE TABLE import_files (
    file TEXT PRIMARY KEY,
    offset INTEGER NOT NULL,
    skipped INTEGER NOT NULL,
    replaced INTEGER NOT NULL,
    verified_offset INTEGER NOT NULL
  ) WITHOUT ROWID;
  CREATE TABLE import_state (name TEXT PRIMARY KEY, value INTEGER NOT NULL) WITHOUT ROWID;
`;

/**
 * What the account feed and the chats of a host are read by: the position a row last changed at, the spawning
 * surface's own id, and the chats of a host that are doing something or were used lately.
 */
const CHAT_LOOKUPS = `
  ALTER TABLE chats ADD COLUMN feed_pos INTEGER GENERATED ALWAYS AS (json_extract(row_json, '$.feedPos')) VIRTUAL;
  ALTER TABLE chats ADD COLUMN spawn_local_id TEXT GENERATED ALWAYS AS (json_extract(row_json, '$.spawnLocalId')) VIRTUAL;
  CREATE INDEX chats_by_feed ON chats (feed_pos) WHERE feed_pos IS NOT NULL;
  CREATE UNIQUE INDEX chats_by_spawn_local_id ON chats (spawn_local_id) WHERE spawn_local_id IS NOT NULL;
  CREATE INDEX chats_busy_on_host ON chats (host_id, chat_id) WHERE chat_state IS NOT 'idle';
  CREATE INDEX chats_by_host_updated ON chats (host_id, last_updated DESC, chat_id);
`;

/** What each chat's record held when it moved over, so the rollback export can tell what has changed since. */
const EXPORT_BASELINE = `
  CREATE TABLE export_baseline (
    chat_id TEXT PRIMARY KEY,
    count INTEGER NOT NULL,
    top INTEGER NOT NULL,
    hash TEXT NOT NULL,
    side_hash TEXT NOT NULL
  ) WITHOUT ROWID;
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

export const MIGRATIONS: Migration[] = [
  { version: 1, up: (db) => db.exec(CHATS + CHATS_FTS + EVENTS + MESSAGES + IMPORT) },
  { version: 2, up: (db) => db.exec(CHAT_LOOKUPS) },
  { version: 3, up: (db) => db.exec(EXPORT_BASELINE) },
  { version: 4, up: (db) => db.exec(ROOT_BRANCHES) },
];
