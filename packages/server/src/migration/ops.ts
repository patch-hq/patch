// The importer's writes: a chat file's lines into the record with the offset reached, in one transaction, so a
// crash leaves the offset where the rows are. Also the progress it keeps and the roster's clearing.

import { applyRows } from '../record-apply.js';
import { pad } from '../record-keys.js';
import { defineOps, defineStatements } from '../db/registry.js';
import { readChunks, rowsOf } from './lines.js';

const S = defineStatements('import', {
  getFile: `SELECT offset, skipped, replaced, verified_offset AS verifiedOffset
    FROM import_files WHERE file = :file`,
  putFile: `INSERT INTO import_files (file, offset, skipped, replaced, verified_offset)
    VALUES (:file, :offset, :skipped, :replaced, 0)
    ON CONFLICT (file) DO UPDATE SET offset = excluded.offset,
      skipped = skipped + excluded.skipped, replaced = replaced + excluded.replaced`,
  verified: 'UPDATE import_files SET verified_offset = :offset WHERE file = :file',
  filesAfter: 'SELECT file, offset FROM import_files WHERE file > :after ORDER BY file LIMIT :n',
  getState: 'SELECT value FROM import_state WHERE name = :name',
  putState: `INSERT INTO import_state (name, value) VALUES (:name, :value)
    ON CONFLICT (name) DO UPDATE SET value = excluded.value`,
  dropEvent: 'DELETE FROM events WHERE chat_id = :chatId AND seq = :seq',
  dropRef: "DELETE FROM side WHERE chat_id = :chatId AND kind = 'ref' AND key = :key",
  clearChats: `DELETE FROM chats WHERE chat_id IN (SELECT chat_id FROM chats ORDER BY chat_id LIMIT :n)`,
});

export interface FileState {
  offset: number;
  skipped: number;
  replaced: number;
  verifiedOffset: number;
}

export const NOT_IMPORTED: FileState = { offset: 0, skipped: 0, replaced: 0, verifiedOffset: 0 };

export interface Imported {
  /** Bytes imported by this call. */
  moved: number;
  skipped: number;
  /** Events a later line for the same seq replaced, as the old store's load lets the latest line win. */
  replaced: number;
  /** Bytes past the last newline up to `upTo`: a line still being written, or torn by a crash. */
  torn: number;
}

export const IMPORT = defineOps('import', {
  /** Imports the file from where it got to up to `upTo`, a chunk of lines at a time. */
  file: (
    tx,
    p: { file: string; path: string; chatId: string; upTo: number; blobDir: string },
  ): Imported => {
    const from = (tx.get(S.getFile, { file: p.file }) as FileState | undefined)?.offset ?? 0;
    let end = from;
    let skipped = 0;
    let replaced = 0;
    for (const chunk of readChunks(p.path, from, p.upTo)) {
      const read = rowsOf(chunk.text, p.chatId);
      skipped += read.skipped;
      for (const row of read.rows) {
        if (applyRows(tx, [row], p.blobDir).outcomes[0] !== 'conflict') continue;
        const seq = (row as { seq: number }).seq;
        tx.run(S.dropEvent, { chatId: row.chatId, seq });
        tx.run(S.dropRef, { chatId: row.chatId, key: pad(seq) });
        applyRows(tx, [row], p.blobDir);
        replaced++;
      }
      end = chunk.end;
    }
    tx.run(S.putFile, { file: p.file, offset: end, skipped, replaced });
    return { moved: end - from, skipped, replaced, torn: p.upTo - end };
  },

  verified: (tx, p: { file: string; offset: number }) => {
    tx.run(S.verified, p);
  },

  setState: (tx, p: { name: string; value: number }) => {
    tx.run(S.putState, p);
  },

  /** Removes up to `n` chats from the roster; returns how many went. */
  clearChats: (tx, p: { n: number }): number => tx.run(S.clearChats, p).changes,
});

export const IMPORT_PROGRESS = defineOps('importProgress', {
  /** The files after `after`, with how far each has been imported. */
  files: (tx, p: { after: string; n: number }): Array<[file: string, offset: number]> =>
    tx.all(S.filesAfter, p).map((r) => [r.file as string, r.offset as number]),

  fileState: (tx, p: { file: string }): FileState =>
    (tx.get(S.getFile, p) as FileState | undefined) ?? NOT_IMPORTED,

  state: (tx, p: { name: string }): number | null =>
    (tx.get(S.getState, p)?.value as number | undefined) ?? null,
});
