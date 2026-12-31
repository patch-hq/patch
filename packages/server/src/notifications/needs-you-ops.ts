// The database work of the asks the user has been told of: one row per chat.

import { defineOps, defineStatements } from '../db/registry.js';

const S = defineStatements('needsYou', {
  put: `INSERT INTO needs_you (chat_id, asks) VALUES (:chatId, :asks)
    ON CONFLICT (chat_id) DO UPDATE SET asks = excluded.asks`,
  remove: 'DELETE FROM needs_you WHERE chat_id = :chatId',
  page: `SELECT chat_id AS chatId, asks FROM needs_you
    WHERE chat_id > :after ORDER BY chat_id LIMIT :n`,
});

export interface StoredAsks {
  chatId: string;
  asks: string;
}

export const NEEDS_YOU = defineOps('needsYou', {
  put: (tx, p: StoredAsks) => {
    tx.run(S.put, { ...p });
  },
  remove: (tx, p: { chatId: string }) => {
    tx.run(S.remove, p);
  },
  page: (tx, p: { after: string; limit: number }): StoredAsks[] =>
    tx.all(S.page, { after: p.after, n: p.limit }) as unknown as StoredAsks[],
});
