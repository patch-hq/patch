// The database's schema, as ordered migrations. A migration adds tables, columns and indexes, and may run a
// bounded, batched backfill. It never rewrites a table: `migrate` refuses one that does.

import { RESERVED_SPECIAL_THREAD_IDS } from '@patch/wire';
import { INDEXED_SORTS, primary } from '../roster-keys.js';
import { MAX_INDEXED_CHARS } from '../record-message.js';
import type { Sqlite } from './sqlite.js';

export interface Migration {
  version: number;
  up(db: Sqlite): void;
}

/** Each pass halves a run of spaces, so five passes collapse any run of up to 32. */
const COLLAPSE_PASSES = 5;

/** SQL for `expr` with every whitespace character a space and runs of spaces shortened, trimmed. */
function collapsed(expr: string): string {
  let sql = `replace(replace(replace(${expr}, char(10), ' '), char(13), ' '), char(9), ' ')`;
  for (let pass = 0; pass < COLLAPSE_PASSES; pass++) sql = `replace(${sql}, '  ', ' ')`;
  return `trim(${sql})`;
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

  CREATE VIRTUAL TABLE chats_fts USING fts5(
    name, preview, status_summary, content = '', contentless_delete = 1, tokenize = 'trigram'
  );
  CREATE TRIGGER chats_fts_insert AFTER INSERT ON chats BEGIN
    INSERT INTO chats_fts (rowid, name, preview, status_summary) VALUES (
      new.rowid,
      json_extract(new.row_json, '$.name'),
      json_extract(new.row_json, '$.preview'),
      json_extract(new.row_json, '$.statusSummary')
    );
  END;
  CREATE TRIGGER chats_fts_update AFTER UPDATE OF row_json ON chats BEGIN
    DELETE FROM chats_fts WHERE rowid = old.rowid;
    INSERT INTO chats_fts (rowid, name, preview, status_summary) VALUES (
      new.rowid,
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

/** The text is stored once, in `events.body`; the index keeps trigrams and `msg_key` says whose they are. */
const MESSAGES = `
  CREATE TABLE msg_key (
    rowid INTEGER PRIMARY KEY,
    chat_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    role TEXT NOT NULL,
    ts INTEGER
  );
  CREATE UNIQUE INDEX msg_key_by_event ON msg_key (chat_id, seq);
  CREATE VIRTUAL TABLE msg_fts USING fts5(text, content = '', contentless_delete = 1, tokenize = 'trigram');

  CREATE TRIGGER msg_index AFTER INSERT ON events
  WHEN new.type = 'chat.message'
    AND json_extract(new.body, '$.role') IN ('user', 'assistant')
    AND json_type(new.body, '$.content') = 'text'
  BEGIN
    INSERT INTO msg_key (chat_id, seq, role, ts)
      SELECT new.chat_id, new.seq, json_extract(new.body, '$.role'), new.ts
      WHERE length(${collapsed("json_extract(new.body, '$.content')")}) > 0;
    INSERT INTO msg_fts (rowid, text)
      SELECT rowid, substr(${collapsed("json_extract(new.body, '$.content')")}, 1, ${MAX_INDEXED_CHARS})
      FROM msg_key WHERE chat_id = new.chat_id AND seq = new.seq;
  END;
  CREATE TRIGGER msg_unindex AFTER DELETE ON events BEGIN
    DELETE FROM msg_fts WHERE rowid IN (SELECT rowid FROM msg_key WHERE chat_id = old.chat_id AND seq = old.seq);
    DELETE FROM msg_key WHERE chat_id = old.chat_id AND seq = old.seq;
  END;
`;

export const MIGRATIONS: Migration[] = [
  { version: 1, up: (db) => db.exec(CHATS + EVENTS + MESSAGES) },
];
