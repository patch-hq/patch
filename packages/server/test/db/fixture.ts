// Statements and ops that exercise the schema; the real owners register theirs the same way.

import { threadId } from 'node:worker_threads';
import { defineOps, defineStatements } from '../../src/db/registry.js';

const S = defineStatements('fixture', {
  upsertChat: `INSERT INTO chats (chat_id, row_json) VALUES (:chatId, :json)
    ON CONFLICT (chat_id) DO UPDATE SET row_json = excluded.row_json`,
  insertEvent: `INSERT INTO events (chat_id, seq, branch, type, ts, fmt, body)
    VALUES (:chatId, :seq, :branch, :type, :ts, 1, :body)`,
  page: `SELECT seq, type, body FROM events WHERE chat_id = :chatId AND seq < :before ORDER BY seq DESC LIMIT :limit`,
  latestOfType: `SELECT seq FROM events WHERE chat_id = :chatId AND type = :type ORDER BY seq DESC LIMIT :limit`,
  roster: `SELECT chat_id FROM chats WHERE hidden = 0 ORDER BY last_user_activity DESC LIMIT :limit`,
  byFolder: `SELECT chat_id FROM chats WHERE folder = :folder ORDER BY last_user_activity DESC LIMIT :limit`,
  byJob: `SELECT chat_id FROM chats WHERE job_id = :jobId LIMIT :limit`,
  snoozed: `SELECT chat_id FROM chats WHERE hidden = 0 AND snoozed_until > :now LIMIT :limit`,
  messageHits: `SELECT k.chat_id, k.seq FROM msg_fts f JOIN msg_key k ON k.rowid = f.rowid
    WHERE msg_fts MATCH :term LIMIT :limit`,
  chatHits: `SELECT rowid FROM chats_fts WHERE chats_fts MATCH :term LIMIT :limit`,
  deleteEvent: `DELETE FROM events WHERE chat_id = :chatId AND seq = :seq`,
});

interface Appended {
  chatId: string;
  seq: number;
  type?: string;
  body?: unknown;
}

export const fixture = defineOps('fixture', {
  upsertChat: (tx, p: { chatId: string; row: Record<string, unknown> }) => {
    tx.run(S.upsertChat, { chatId: p.chatId, json: JSON.stringify(p.row) });
  },
  append: (tx, events: Appended[]) => {
    for (const e of events) {
      tx.run(S.insertEvent, {
        chatId: e.chatId,
        seq: e.seq,
        branch: 'main',
        type: e.type ?? 'chat.message',
        ts: 1000 + e.seq,
        body: JSON.stringify(e.body ?? {}),
      });
    }
    return events.length;
  },
  deleteEvent: (tx, p: { chatId: string; seq: number }) => {
    tx.run(S.deleteEvent, p);
  },
  fail: (_tx, p: { message: string }) => {
    throw new Error(p.message);
  },
  page: (tx, p: { chatId: string; before: number; limit: number }) => tx.all(S.page, p),
  latestOfType: (tx, p: { chatId: string; type: string; limit: number }) =>
    tx.all(S.latestOfType, p),
  roster: (tx, p: { limit: number }) => tx.all(S.roster, p),
  byFolder: (tx, p: { folder: string; limit: number }) => tx.all(S.byFolder, p),
  byJob: (tx, p: { jobId: string; limit: number }) => tx.all(S.byJob, p),
  snoozed: (tx, p: { now: number; limit: number }) => tx.all(S.snoozed, p),
  messageHits: (tx, p: { term: string; limit: number }) => tx.all(S.messageHits, p),
  chatHits: (tx, p: { term: string; limit: number }) => tx.all(S.chatHits, p),
  tryWrite: (tx) => tx.run(S.deleteEvent, { chatId: 'x', seq: 0 }),
  whoami: () => threadId,
  die: () => process.exit(3),
});

export const FIXTURE_MODULE = new URL('./fixture.ts', import.meta.url).href;
