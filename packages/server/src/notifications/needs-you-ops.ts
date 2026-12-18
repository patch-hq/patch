// The reminder schedule's database work: one row per chat that needs the user.

import { defineOps, defineStatements } from '../db/registry.js';

const S = defineStatements('needsYou', {
  put: `INSERT INTO needs_you (chat_id, asks, step, due_at) VALUES (:chatId, :asks, :step, :dueAt)
    ON CONFLICT (chat_id) DO UPDATE SET asks = excluded.asks, step = excluded.step, due_at = excluded.due_at`,
  remove: 'DELETE FROM needs_you WHERE chat_id = :chatId',
  page: `SELECT chat_id AS chatId, asks, step, due_at AS dueAt FROM needs_you
    WHERE chat_id > :after ORDER BY chat_id LIMIT :n`,
});

export interface StoredReminder {
  chatId: string;
  asks: string;
  step: number;
  dueAt: number;
}

export const NEEDS_YOU = defineOps('needsYou', {
  put: (tx, p: StoredReminder) => {
    tx.run(S.put, { ...p });
  },
  remove: (tx, p: { chatId: string }) => {
    tx.run(S.remove, p);
  },
  page: (tx, p: { after: string; limit: number }): StoredReminder[] =>
    tx.all(S.page, { after: p.after, n: p.limit }) as unknown as StoredReminder[],
});
