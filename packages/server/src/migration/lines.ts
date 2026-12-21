// Reading the old jsonl files: in chunks that end on a line, and as the rows the record keeps for them. Both the
// importer and its verification read through here, so they cannot disagree about what a file holds.

import { createHash } from 'node:crypto';
import { closeSync, openSync, readSync } from 'node:fs';
import { rootBranchId } from '@patch/wire';
import { toRow, type Row } from '../record-rows.js';

/** The most of a file held in memory at once; a longer line grows its chunk to fit. */
export const CHUNK_BYTES = 4 * 1024 * 1024;

/** The file a chat's old record is in: its id with anything that is not a safe path segment made `_`. */
export function fileStem(chatId: string): string {
  return chatId.replace(/[^A-Za-z0-9_-]/g, '_');
}

export interface Chunk {
  text: string;
  /** The offset just past the chunk's last newline. */
  end: number;
}

/**
 * The lines in bytes `[from, to)`, a chunk at a time. A last line with no newline is not yielded: it is either
 * still being written or was torn by a crash, and the caller sees it as bytes left after the last `end`.
 */
export function* readChunks(path: string, from: number, to: number): Generator<Chunk> {
  const fd = openSync(path, 'r');
  try {
    let at = from;
    let want = CHUNK_BYTES;
    while (at < to) {
      const buffer = Buffer.allocUnsafe(Math.min(want, to - at));
      if (readSync(fd, buffer, 0, buffer.length, at) < buffer.length) {
        throw new Error(`${path} is shorter than the ${to} bytes already imported from it`);
      }
      const cut = buffer.lastIndexOf(10) + 1;
      if (cut === 0) {
        if (at + buffer.length >= to) return;
        want *= 2;
        continue;
      }
      yield { text: buffer.toString('utf8', 0, cut), end: at + cut };
      at += cut;
      want = CHUNK_BYTES;
    }
  } finally {
    closeSync(fd);
  }
}

/**
 * The rows of the lines in `text`, which belong to `chatId`. A line that is not JSON is counted, as the old
 * store skipped it silently; a line that names another chat is a fault.
 */
export function rowsOf(text: string, chatId: string): { rows: Row[]; skipped: number } {
  const rows: Row[] = [];
  let skipped = 0;
  for (const line of text.split('\n')) {
    if (line === '') continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      skipped++;
      continue;
    }
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      skipped++;
      continue;
    }
    const said = (entry as { chatId?: unknown }).chatId;
    if (typeof said === 'string' && said !== chatId) {
      throw new Error(`a line in the file of chat ${chatId} belongs to chat ${said}`);
    }
    // The old store left a question's branch off when it was on the main one.
    const fields = entry as Record<string, unknown>;
    const row = toRow(
      fields.question !== undefined && fields.branchId === undefined
        ? { ...fields, branchId: rootBranchId(chatId) }
        : fields,
      chatId,
    );
    if (row) rows.push(row);
  }
  return { rows, skipped };
}

export const digestOf = (body: string): string => createHash('sha256').update(body).digest('hex');

/** The count, highest seq and a hash of every event's content, in seq order. */
export interface Summary {
  count: number;
  top: number;
  hash: string;
}

export class SummaryBuilder {
  private readonly hash = createHash('sha256');
  private count = 0;
  private top = -1;

  /** Events must be added in ascending seq. */
  add(seq: number, digest: string): void {
    this.hash.update(`${seq}:${digest}\n`);
    this.count++;
    this.top = seq;
  }

  result(): Summary {
    return { count: this.count, top: this.top, hash: this.hash.digest('hex') };
  }
}

/** Each event's content digest by seq, the last line for a seq winning, for the first `upTo` bytes of the file. */
export function fileDigests(path: string, chatId: string, upTo: number): Map<number, string> {
  const digests = new Map<number, string>();
  for (const chunk of readChunks(path, 0, upTo)) {
    for (const row of rowsOf(chunk.text, chatId).rows) {
      if (row.kind === 'event') digests.set(row.seq, digestOf(row.body));
    }
  }
  return digests;
}

export function summaryOf(digests: Map<number, string>): Summary {
  const summary = new SummaryBuilder();
  for (const seq of [...digests.keys()].sort((a, b) => a - b)) summary.add(seq, digests.get(seq)!);
  return summary.result();
}
