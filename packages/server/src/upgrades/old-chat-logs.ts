// Chats' histories were one file each under `chat-logs/`; they are in the database. There can be gigabytes of them,
// so they go in once the server is running, the newest first and a little at a time, and each file is moved aside
// once it is in: one still in place is still to do.
//
// A chat's first event goes in last, so the record holding it says the whole history is there. That is how a chat
// given its history by an earlier release is told from one that was not.

import {
  createReadStream,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { rootBranchId } from '@patch/wire';
import type { Logger } from 'pino';
import { toRow, type Row } from '../record-rows.js';
import { BLOBS_DIR, type Store } from '../store.js';
import { OLD_CHAT_LOG, OLD_CHAT_LOG_READ } from './old-chat-log-ops.js';
import { isRecord } from './saved-json.js';

/** About this much goes in at once: every other write to the database waits for it. */
const PIECE_CHARS = 128 * 1024;

type EventRow = Extract<Row, { kind: 'event' }>;

/** What a log holds, a later line for an event in place of an earlier one. */
async function readLog(path: string, stem: string): Promise<{ events: EventRow[]; rest: Row[] }> {
  const events = new Map<number, EventRow>();
  const rest: Row[] = [];
  let chatId: string | undefined;
  for await (const line of createInterface({ input: createReadStream(path) })) {
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      // A line half written when the server stopped.
      continue;
    }
    if (!isRecord(entry)) continue;
    // The file's name is the chat's id with anything unsafe in a path replaced, so a line that says it is right.
    if (typeof entry['chatId'] === 'string') chatId ??= entry['chatId'];
    const chat = chatId ?? stem;
    // The branch was left off a question on the main one.
    const whole =
      entry['question'] !== undefined && entry['branchId'] === undefined
        ? { ...entry, branchId: rootBranchId(chat) }
        : entry;
    const row = toRow(whole, chat);
    if (row?.kind === 'event') events.set(row.seq, row);
    else if (row) rest.push(row);
  }
  return { events: [...events.values()].sort((a, b) => a.seq - b.seq), rest };
}

function* piecesOf(rows: readonly Row[]): Generator<Row[]> {
  let piece: Row[] = [];
  let chars = 0;
  for (const row of rows) {
    piece.push(row);
    chars += row.kind === 'event' ? row.body.length : 0;
    if (chars < PIECE_CHARS && piece.length < 200) continue;
    yield piece;
    piece = [];
    chars = 0;
  }
  if (piece.length > 0) yield piece;
}

export class OldChatLogs {
  private stopped = false;
  private running: Promise<void> = Promise.resolve();
  private readonly dir: string;
  private readonly blobDir: string;

  constructor(
    private readonly store: Pick<Store, 'db'>,
    accountDir: string,
    private readonly logger: Logger,
  ) {
    this.dir = join(accountDir, 'chat-logs');
    this.blobDir = join(accountDir, BLOBS_DIR);
  }

  start(): void {
    this.running = this.takeIn().catch((err: unknown) =>
      this.logger.error({ err }, 'old chats: stopped; the rest go in on the next start'),
    );
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.running;
  }

  async takeIn(): Promise<void> {
    if (!existsSync(this.dir)) return;
    const names = readdirSync(this.dir)
      .filter((name) => name.endsWith('.jsonl'))
      .map((name) => ({ name, at: statSync(join(this.dir, name)).mtimeMs }))
      .sort((a, b) => b.at - a.at);
    if (names.length === 0) return;
    const aside = join(this.dir, 'taken-in');
    mkdirSync(aside, { recursive: true });
    const started = Date.now();
    let added = 0;
    let failed = 0;
    for (const { name } of names) {
      try {
        added += await this.add(name);
        if (this.stopped) return;
        renameSync(join(this.dir, name), join(aside, name));
      } catch (err) {
        failed++;
        this.logger.error({ err, name }, 'old chats: this one could not go in; it is left');
      }
    }
    this.logger.info(
      { chats: names.length, added, failed, ms: Date.now() - started },
      'old chats: in the database',
    );
  }

  /** How many entries the record was missing. */
  private async add(name: string): Promise<number> {
    const { db } = this.store;
    const { events, rest } = await readLog(join(this.dir, name), name.slice(0, -'.jsonl'.length));
    const first = events[0];
    if (first) {
      const at = { chatId: first.chatId, seq: first.seq };
      if (JSON.parse(await db.read(OLD_CHAT_LOG_READ.holds, at)) === true) return 0;
    }
    let added = 0;
    for (const rows of piecesOf([...events.slice(1).reverse(), ...rest, ...events.slice(0, 1)])) {
      if (this.stopped) break;
      added += await db.write(OLD_CHAT_LOG.add, { rows, blobDir: this.blobDir });
    }
    return added;
  }
}
