// The database's schema, as ordered migrations. A migration adds tables, columns and indexes, and may run a
// bounded, batched backfill. It never rewrites a table: `migrate` refuses one that does.

import type { Sqlite } from './sqlite.js';

export interface Migration {
  version: number;
  up(db: Sqlite): void;
}

const CHATS = `
  CREATE TABLE chats (
    chat_id TEXT PRIMARY KEY,
    row_json TEXT NOT NULL,
    host_id TEXT GENERATED ALWAYS AS (json_extract(row_json, '$.hostId')) VIRTUAL,
    folder TEXT GENERATED ALWAYS AS (json_extract(row_json, '$.folder')) VIRTUAL,
    status TEXT GENERATED ALWAYS AS (json_extract(row_json, '$.status')) VIRTUAL,
    hidden INTEGER GENERATED ALWAYS AS (json_extract(row_json, '$.hidden')) VIRTUAL,
    pinned INTEGER GENERATED ALWAYS AS (json_extract(row_json, '$.pinned')) VIRTUAL,
    last_updated INTEGER GENERATED ALWAYS AS (json_extract(row_json, '$.lastUpdated')) VIRTUAL,
    last_user_activity INTEGER GENERATED ALWAYS AS (json_extract(row_json, '$.lastUserActivity')) VIRTUAL,
    snoozed_until INTEGER GENERATED ALWAYS AS (json_extract(row_json, '$.snoozedUntil')) VIRTUAL,
    job_id TEXT GENERATED ALWAYS AS (json_extract(row_json, '$.jobId')) VIRTUAL
  );
  CREATE INDEX chats_by_activity ON chats (hidden, last_user_activity);
  CREATE INDEX chats_by_folder ON chats (folder, last_user_activity);
  CREATE INDEX chats_by_host ON chats (host_id, last_user_activity);
  CREATE INDEX chats_by_job ON chats (job_id, last_updated);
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

const MESSAGES = `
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

  CREATE TRIGGER msg_index AFTER INSERT ON events BEGIN${INDEX_MESSAGE}
  END;
  CREATE TRIGGER msg_reindex AFTER UPDATE OF type, body, ts ON events BEGIN${UNINDEX_MESSAGE}${INDEX_MESSAGE}
  END;
  CREATE TRIGGER msg_unindex AFTER DELETE ON events BEGIN${UNINDEX_MESSAGE}
  END;
`;

export const MIGRATIONS: Migration[] = [
  { version: 1, up: (db) => db.exec(CHATS + CHATS_FTS + EVENTS + MESSAGES) },
];
