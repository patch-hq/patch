import { Search } from '../../src/search.js';
import { callOp, migratedDb } from './helpers.js';
import '../../src/db/search-ops.js';

export type Db = ReturnType<typeof migratedDb>;

export function chat(db: Db, chatId: string, name: string | null, lastUpdated = 100): void {
  db.prepare('INSERT INTO chats (chat_id, row_json) VALUES (?, ?)').run(
    chatId,
    JSON.stringify({ name, preview: null, statusSummary: null, lastUpdated }),
  );
}

export function message(
  db: Db,
  chatId: string,
  seq: number,
  role: string,
  content: unknown,
  ts: number | null = 5000 + seq,
): void {
  db.prepare(
    `INSERT INTO events (chat_id, seq, branch, type, ts, fmt, body) VALUES (?, ?, 'main', 'chat.message', ?, 1, ?)`,
  ).run(chatId, seq, ts, JSON.stringify({ type: 'chat.message', role, content }));
}

/** A Search whose reads run in this thread, through the same serialisation a reader worker applies. */
export function searcher(db: Db): Search {
  return new Search({
    read: async (op, params) => JSON.stringify(callOp(db, op, params) ?? null),
  });
}

export const ids = (page: { hits: { chatId: string }[] }): string[] =>
  page.hits.map((h) => h.chatId);
