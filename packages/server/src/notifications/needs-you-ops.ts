// The needs-you reminders' database work: one row per chat that needs the user.

import { defineOps, defineStatements } from '../db/registry.js';

const S = defineStatements('needsYou', {
  put: `INSERT INTO needs_you (chat_id, asks, pushed_at) VALUES (:chatId, :asks, :pushedAt)
    ON CONFLICT (chat_id) DO UPDATE SET asks = excluded.asks, pushed_at = excluded.pushed_at`,
  remove: 'DELETE FROM needs_you WHERE chat_id = :chatId',
  page: `SELECT chat_id AS chatId, asks, pushed_at AS pushedAt FROM needs_you
    WHERE chat_id > :after ORDER BY chat_id LIMIT :n`,
});

export interface StoredReminder {
  chatId: string;
  asks: string;
  pushedAt: number | null;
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
