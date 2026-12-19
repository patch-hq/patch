// The importer's writes: a chat file's lines into the record with the offset reached, in one transaction, so a
// crash leaves the offset where the rows are. Also the progress it keeps and the roster's clearing.

import { applyRows } from '../record-apply.js';
import { pad } from '../record-keys.js';
import { defineOps, defineStatements } from '../db/registry.js';
import {
  CLEAR_MESSAGE_INDEX,
  DROP_MESSAGE_TRIGGERS,
  INDEX_MESSAGES_IN_RANGE,
  MESSAGE_TRIGGERS,
} from '../db/schema.js';
import { digestOf, readChunks, rowsOf, summaryOf, type Summary } from './lines.js';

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
  putBaseline: `INSERT INTO export_baseline (chat_id, count, top, hash, side_hash)
    VALUES (:chatId, :count, :top, :hash, :sideHash)
    ON CONFLICT (chat_id) DO UPDATE SET count = excluded.count, top = excluded.top,
      hash = excluded.hash, side_hash = excluded.side_hash`,
  clearChats: `DELETE FROM chats WHERE chat_id IN (SELECT chat_id FROM chats ORDER BY chat_id LIMIT :n)`,
});

export interface FileState {
  offset: number;
  skipped: number;
  replaced: number;
  verifiedOffset: number;
}

export interface VerifiedMark {
  file: string;
  offset: number;
  chatId: string;
  count: number;
  top: number;
  hash: string;
  sideHash: string;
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
  /**
   * What the file held as it was read, for an import that began at its start: the count, highest seq and content
   * hash of every event, the last line for a seq winning. Verification compares it with the database's own
   * reading of the same chat. Null when the import began part way in, and the file has to be read again.
   */
  summary: Summary | null;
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
    const digests = from === 0 ? new Map<number, string>() : null;
    for (const chunk of readChunks(p.path, from, p.upTo)) {
      const read = rowsOf(chunk.text, p.chatId);
      skipped += read.skipped;
      for (const row of read.rows) {
        if (digests !== null && row.kind === 'event') digests.set(row.seq, digestOf(row.body));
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
    return {
      moved: end - from,
      skipped,
      replaced,
      torn: p.upTo - end,
      summary: digests === null ? null : summaryOf(digests),
    };
  },

  /**
   * The files are verified up to their offsets; notes what each chat's record held then, for the rollback
   * export. Many at a time, so verification pays for one commit, not one a file. The offset is only a hint that
   * the file need not be read again: a mark lost to a crash costs a second look, never a wrong answer.
   */
  verified: (tx, p: { marks: VerifiedMark[] }) => {
    for (const m of p.marks) {
      tx.run(S.verified, { file: m.file, offset: m.offset });
      tx.run(S.putBaseline, {
        chatId: m.chatId,
        count: m.count,
        top: m.top,
        hash: m.hash,
        sideHash: m.sideHash,
      });
    }
  },

  /** The rollback export has written the chat's changes into its file: the files now match what it holds. */
  baseline: (
    tx,
    p: { chatId: string; count: number; top: number; hash: string; sideHash: string },
  ) => {
    tx.run(S.putBaseline, p);
  },

  /**
   * Takes the message triggers off, so the import writes events without indexing each one. The index is built
   * afterwards, a range of chats at a time, and the triggers go back with the last range. The database serves
   * nothing until the cutover, and the state says which side of that a stopped run is on: a run that stops
   * part way through the build starts it again from an empty index.
   */
  deferIndex: (tx) => {
    tx.db.exec(DROP_MESSAGE_TRIGGERS);
    tx.run(S.putState, { name: 'messageIndex', value: 0 });
  },

  /** Empties the index ahead of a build. */
  clearIndex: (tx) => {
    tx.db.exec(CLEAR_MESSAGE_INDEX);
  },

  /**
   * Indexes the messages of the next `n` chats with events after `after`; returns the last chat it covered, or
   * null when there are none left.
   */
  buildIndex: (tx, p: { after: string; n: number }): { last: string | null; chats: number } => {
    const ids = tx.db
      .prepare(
        'SELECT chat_id FROM events WHERE chat_id > :after GROUP BY chat_id ORDER BY chat_id LIMIT :n',
      )
      .all({ after: p.after, n: p.n });
    const last = ids.at(-1)?.chat_id as string | undefined;
    if (last === undefined) return { last: null, chats: 0 };
    for (const sql of INDEX_MESSAGES_IN_RANGE)
      tx.db.prepare(sql).run({ after: p.after, upTo: last });
    return { last, chats: ids.length };
  },

  /** The index is whole: the triggers keep it so from here. */
  finishIndex: (tx) => {
    tx.db.exec(MESSAGE_TRIGGERS);
    tx.run(S.putState, { name: 'messageIndex', value: 1 });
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
