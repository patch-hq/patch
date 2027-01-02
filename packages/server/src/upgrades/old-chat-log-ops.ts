import { defineOps, defineStatements } from '../db/registry.js';
import { applyRows } from '../record-apply.js';
import type { Row } from '../record-rows.js';

const S = defineStatements('oldChatLog', {
  held: 'SELECT 1 FROM events WHERE chat_id = :chatId AND seq = :seq',
});

export const OLD_CHAT_LOG = defineOps('oldChatLog', {
  /** Adds the rows the record lacks; an event it holds already is as new or newer. */
  add: (tx, p: { rows: Row[]; blobDir: string }): number => {
    const missing = p.rows.filter(
      (row) =>
        row.kind !== 'event' || tx.get(S.held, { chatId: row.chatId, seq: row.seq }) === undefined,
    );
    applyRows(tx, missing, p.blobDir);
    return missing.length;
  },
});

export const OLD_CHAT_LOG_READ = defineOps('oldChatLogRead', {
  holds: (tx, p: { chatId: string; seq: number }): boolean => tx.get(S.held, p) !== undefined,
});
