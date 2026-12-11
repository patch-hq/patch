// The search index over what was said in every chat (spec/03 § Chat search).
//
// A SQLite FTS5 trigram table in the data directory, derived from the chat
// record files and never the other way round. `advance` is the only write: it
// takes in the bytes a chat's file has gained since the offset recorded for it,
// so live commits, catch-up after a restart and a crash half way through all
// travel the same road. An index that cannot be trusted (another version, a
// damaged file) is deleted and rebuilt from the record, loudly.

import { closeSync, existsSync, fstatSync, openSync, readSync, rmSync } from 'node:fs';
import type { ChatSearchIndexing, WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import { messageOf, seqOf, SEQ_LIMIT, type RecordMessage } from './record-message.js';

/** Bumped whenever the schema or what is indexed changes; an older index is rebuilt. */
const INDEX_VERSION = 1;
// Vite 5 does not know `node:sqlite` is built in and strips the prefix, so any
// test that loads this file would fail to resolve a static import.
const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
type DatabaseSync = InstanceType<typeof DatabaseSync>;
/** Trigrams cannot match a fragment shorter than this. */
export const MIN_MESSAGE_TERM = 3;
/** Messages indexed per turn of the event loop during catch-up, so a huge chat never holds it. */
const CATCH_UP_MESSAGES = 100;
/** Bytes of a chat's file read per step. */
const READ_CHUNK = 1024 * 1024;
const MESSAGE_MARK = '"chat.message"';

/**
 * A message's row id packs its chat and seq (`chatNum * SEQ_LIMIT + seq`), so a
 * match is attributed to its chat from the index's own row ids, without
 * reading a message row back.
 */
const SCHEMA = `
  CREATE TABLE chat (num INTEGER PRIMARY KEY, chat_id TEXT NOT NULL UNIQUE, bytes INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE message (
    id INTEGER PRIMARY KEY,
    role TEXT NOT NULL,
    created_at INTEGER,
    text TEXT NOT NULL
  );
  CREATE VIRTUAL TABLE message_fts USING fts5(
    text, content='message', content_rowid='id', tokenize='trigram'
  );
  CREATE TRIGGER message_ai AFTER INSERT ON message BEGIN
    INSERT INTO message_fts (rowid, text) VALUES (new.id, new.text);
  END;
  CREATE TRIGGER message_ad AFTER DELETE ON message BEGIN
    INSERT INTO message_fts (message_fts, rowid, text) VALUES ('delete', old.id, old.text);
  END;
  CREATE TRIGGER message_au AFTER UPDATE ON message BEGIN
    INSERT INTO message_fts (message_fts, rowid, text) VALUES ('delete', old.id, old.text);
    INSERT INTO message_fts (rowid, text) VALUES (new.id, new.text);
  END;
`;

export interface ChatMessageMatches {
  count: number;
  /** Seq of the newest matching message. */
  newestSeq: number;
}

export interface ChatSearchIndexOptions {
  dbPath: string;
  /** The record file of a chat. */
  pathOf: (chatId: string) => string;
  logger: Pick<Logger, 'warn'>;
}

export class ChatSearchIndex {
  private readonly db: DatabaseSync;
  private progress: ChatSearchIndexing | null = null;
  /** Each chat's number, which its messages' row ids are built from. */
  private readonly nums = new Map<string, number>();
  private readonly chatOf = new Map<number, string>();
  private readonly statements;

  constructor(private readonly opts: ChatSearchIndexOptions) {
    this.db = this.open();
    this.db.exec('PRAGMA synchronous = NORMAL');
    const sql = (text: string) => this.db.prepare(text);
    this.statements = {
      newChat: sql('INSERT INTO chat (chat_id) VALUES (?) RETURNING num'),
      bytes: sql('SELECT bytes FROM chat WHERE num = ?'),
      setBytes: sql('UPDATE chat SET bytes = ? WHERE num = ?'),
      upsert: sql(
        `INSERT INTO message (id, role, created_at, text) VALUES (?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET role = excluded.role, created_at = excluded.created_at, text = excluded.text`,
      ),
      remove: sql('DELETE FROM message WHERE id = ?'),
      removeChat: sql('DELETE FROM message WHERE id >= ? AND id < ?'),
      countChat: sql('SELECT count(*) AS n FROM message WHERE id >= ? AND id < ?'),
      message: sql('SELECT role, created_at AS createdAt, text FROM message WHERE id = ?'),
      match: sql(
        `SELECT rowid / ${SEQ_LIMIT} AS num, count(*) AS count, max(rowid % ${SEQ_LIMIT}) AS newestSeq
         FROM message_fts WHERE message_fts MATCH ? GROUP BY num`,
      ),
      indexed: sql('SELECT chat_id AS chatId FROM chat WHERE bytes > 0'),
    };
    for (const row of this.db
      .prepare('SELECT num, chat_id AS chatId FROM chat')
      .all() as unknown as Array<{ num: number; chatId: string }>) {
      this.nums.set(row.chatId, row.num);
      this.chatOf.set(row.num, row.chatId);
    }
  }

  private open(): DatabaseSync {
    const { dbPath, logger } = this.opts;
    if (existsSync(dbPath)) {
      try {
        const db = new DatabaseSync(dbPath);
        const { user_version: found } = db.prepare('PRAGMA user_version').get() as {
          user_version: number;
        };
        if (found === INDEX_VERSION) return db;
        db.close();
        logger.warn({ found, wanted: INDEX_VERSION }, 'search index: version changed; rebuilding');
      } catch (err) {
        logger.warn({ err }, 'search index: unusable; rebuilding from the chat record');
      }
      for (const suffix of ['', '-wal', '-shm']) rmSync(dbPath + suffix, { force: true });
    }
    const db = new DatabaseSync(dbPath);
    db.exec('PRAGMA journal_mode = WAL');
    db.exec(SCHEMA);
    db.exec(`PRAGMA user_version = ${INDEX_VERSION}`);
    return db;
  }

  private numOf(chatId: string): number {
    let num = this.nums.get(chatId);
    if (num === undefined) {
      num = (this.statements.newChat.get(chatId) as { num: number }).num;
      this.nums.set(chatId, num);
      this.chatOf.set(num, chatId);
    }
    return num;
  }

  /** How far a catch-up has got; null when none is running. */
  get indexing(): ChatSearchIndexing | null {
    return this.progress === null ? null : { ...this.progress };
  }

  /** Take in everything `chatId`'s file has gained. */
  advance(chatId: string): void {
    while (this.step(chatId, Infinity)) continue;
  }

  /**
   * Take in the next stretch of `chatId`'s file: whole lines, until
   * `maxMessages` have been indexed. True when more remains. A file smaller
   * than what was taken in was replaced: the chat is indexed afresh.
   */
  private step(chatId: string, maxMessages: number): boolean {
    let fd: number;
    try {
      fd = openSync(this.opts.pathOf(chatId), 'r');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw err;
    }
    try {
      const size = fstatSync(fd).size;
      const num = this.numOf(chatId);
      let from = (this.statements.bytes.get(num) as { bytes: number }).bytes;
      if (size < from) {
        this.statements.removeChat.run(num * SEQ_LIMIT, (num + 1) * SEQ_LIMIT);
        this.statements.setBytes.run(0, num);
        from = 0;
      }
      if (size === from) return false;
      let want = READ_CHUNK;
      let buf: Buffer;
      // A line longer than the read is waited for by reading more; a torn last line is taken in once its newline lands.
      for (;;) {
        buf = Buffer.alloc(Math.min(size - from, want));
        let read = 0;
        while (read < buf.length) {
          const n = readSync(fd, buf, read, buf.length - read, from + read);
          if (n === 0) break;
          read += n;
        }
        if (buf.includes(0x0a) || from + buf.length >= size) break;
        want *= 2;
      }
      let at = 0;
      let taken = 0;
      this.db.exec('BEGIN');
      try {
        for (
          let nl = buf.indexOf(0x0a, at);
          nl !== -1 && taken < maxMessages;
          nl = buf.indexOf(0x0a, at)
        ) {
          taken += this.take(num, buf.toString('utf8', at, nl));
          at = nl + 1;
        }
        if (at > 0) this.statements.setBytes.run(from + at, num);
        this.db.exec('COMMIT');
      } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
      }
      return from + at < size && at > 0;
    } finally {
      closeSync(fd);
    }
  }

  /** Index the message a line holds, if it holds one; 1 when it did. */
  private take(num: number, line: string): number {
    if (!line.includes(MESSAGE_MARK)) return 0;
    let event: WireEvent;
    try {
      event = JSON.parse(line) as WireEvent;
    } catch {
      return 0;
    }
    const seq = seqOf(event);
    if (event.type !== 'chat.message' || seq === null) return 0;
    const id = num * SEQ_LIMIT + seq;
    const m = messageOf(event);
    if (m) this.statements.upsert.run(id, m.role, m.createdAt, m.text);
    else this.statements.remove.run(id);
    return 1;
  }

  /** Bring every chat up to date, in the order given, between turns of the event loop. */
  async catchUp(chatIds: readonly string[]): Promise<void> {
    this.progress = { chatsDone: 0, chatsTotal: chatIds.length };
    try {
      for (const chatId of chatIds) {
        do {
          await new Promise<void>((resolve) => setImmediate(resolve));
        } while (this.step(chatId, CATCH_UP_MESSAGES));
        this.progress.chatsDone += 1;
      }
    } finally {
      this.progress = null;
    }
  }

  /**
   * Messages containing every term, per chat. Empty when any term is shorter
   * than a trigram: those queries match chat names only.
   */
  matches(terms: readonly string[]): Map<string, ChatMessageMatches> {
    if (terms.length === 0 || terms.some((t) => t.length < MIN_MESSAGE_TERM)) return new Map();
    const query = terms.map((t) => `"${t.replaceAll('"', '""')}"`).join(' AND ');
    const rows = this.statements.match.all(query) as unknown as Array<
      { num: number } & ChatMessageMatches
    >;
    return new Map(rows.map(({ num, ...m }) => [this.chatOf.get(num)!, m]));
  }

  /** Chats whose record file the index has read at least one line of. */
  indexedChats(): Set<string> {
    const rows = this.statements.indexed.all() as unknown as Array<{ chatId: string }>;
    return new Set(rows.map((r) => r.chatId));
  }

  message(chatId: string, seq: number): RecordMessage | null {
    const num = this.nums.get(chatId);
    if (num === undefined) return null;
    const row = this.statements.message.get(num * SEQ_LIMIT + seq) as
      | Omit<RecordMessage, 'seq'>
      | undefined;
    return row ? { seq, ...row } : null;
  }

  /** User and assistant messages the chat's record holds. */
  messageCount(chatId: string): number {
    this.advance(chatId);
    const num = this.nums.get(chatId);
    if (num === undefined) return 0;
    const row = this.statements.countChat.get(num * SEQ_LIMIT, (num + 1) * SEQ_LIMIT);
    return (row as { n: number }).n;
  }

  close(): void {
    this.db.close();
  }
}
