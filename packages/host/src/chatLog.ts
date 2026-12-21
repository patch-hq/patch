// A chat's own history log (spec/04 § History): `~/.patch/chats/<chatId>/events.jsonl`.
//
// One writer per chat. Each record is one JSON line, written with ONE write()
// on an O_APPEND descriptor, so a crash can tear at most the last line — and
// opening the log repairs exactly that. The log is also the chat's seq
// authority: `allocate` hands out every seq the chat ever emits, and a restart
// resumes from the highest seq the log (or the legacy `seq` file / meta mirror)
// has seen, so a seq is never reused.
//
// Durability: a record is written the moment it happens, and fsynced at once
// only where losing it would lose something a person did or a decision that
// was made — a user message, the end of a turn, a new session, a permission
// decision, an import. Everything else is fsynced by a 1 s batch timer and on
// shutdown; a process crash loses nothing either way (the write() already
// reached the kernel), only a host crash can lose the last second.
//
// Reads: the host's own history reads, and its record import to the server.

import { createHash } from 'node:crypto';
import * as nodeFs from 'node:fs';
import { dirname, join } from 'node:path';
import { imageSize } from './imageSize.js';
import { cutAt } from './textClean.js';
import type { Logger } from 'pino';
import {
  CHAT_LOG_VERSION,
  LogRecord,
  type BlobImageSource,
  type BlobRef,
  type LogRecordBody,
  type LoggedEvent,
  type NativeRef,
  isReservedSpecialThread,
  rootBranchId,
} from '@patch/wire';

/**
 * A tool result bigger than this (serialised) goes to the blob store.
 *
 * Measured over 1,201 real chats (27,178 inline tool results, 146.6 MB): the
 * median result is 634 bytes and p90 is 5.3 KB, so a 32 KB limit caught only
 * the 487 biggest and left 48 MB of tool output sitting in transcripts —
 * which is why a chat made of many SMALL results saw no improvement at all
 * from references (one measured at 1.08 MB before and after).
 *
 * At 4 KB that becomes 20.6 MB left inline, for about 2.6 extra blob files
 * per chat. Past here it stops paying: 4K->2K moves another 10.6 MB but
 * costs 3,651 more files, and 2K->1K only 5.1 MB for 3,524 more.
 *
 * The reader never pays a click for this: a row's body is fetched when the
 * row is OPENED (the detail pane only mounts then), so a referenced result
 * reads exactly like an inline one — it just is not carried by every chat
 * open for the 95% of rows nobody expands.
 */
export const BLOB_INLINE_LIMIT_BYTES = 4 * 1024;
/** How long a non-critical record may sit written-but-not-fsynced. */
export const FSYNC_BATCH_MS = 1000;
/** One sparse-index entry per this many records. */
const INDEX_STRIDE = 256;
const READ_CHUNK = 64 * 1024;
const SAVED_INDEX_VERSION = 1;
/** How many bytes before the saved size are kept to notice a log that was rewritten. */
const INDEX_CHECK_BYTES = 64;

/** The index as saved beside a log (`events.jsonl.idx`). */
interface SavedIndex {
  v: number;
  stride: number;
  size: number;
  records: number;
  indexHw: number;
  index: IndexEntry[];
  tail: string;
}
/** A synchronous pass over a chat's log longer than this is named in the host log: it freezes the event loop. */
const SLOW_SCAN_MS = 250;
const PREVIEW_CHARS = 200;

export type ChatLogFs = Pick<
  typeof nodeFs,
  | 'openSync'
  | 'writeSync'
  | 'fsyncSync'
  | 'closeSync'
  | 'ftruncateSync'
  | 'fstatSync'
  | 'readSync'
  | 'existsSync'
  | 'mkdirSync'
  | 'readFileSync'
  | 'renameSync'
>;

/** Appending to a chat's history failed. The turn it belongs to fails with `history_write_failed`. */
export class HistoryWriteError extends Error {
  constructor(
    readonly chatId: string,
    message: string,
  ) {
    super(`history log for ${chatId}: ${message}`);
    this.name = 'HistoryWriteError';
  }
}

export interface ChatLogOptions {
  /** `~/.patch/chats/<chatId>` for a chat. */
  chatDir: (chatId: string) => string;
  /** `~/.patch/blobs`. */
  blobsDir: string;
  logger: Logger;
  now: () => number;
  fs?: Partial<ChatLogFs>;
  fsyncBatchMs?: number;
}

export interface AppendOptions {
  branchId: string;
  /** Record seq. Defaults to the chat's high-water mark (the last seq allocated). */
  seq?: number;
  nativeRef?: NativeRef;
  /** Drop this record if the open turn already logged one with the same key (a harness re-send). */
  dedupeKey?: string;
  /** fsync before returning. */
  sync?: boolean;
  /** The turn the record belongs to. Defaults to the chat's open turn. */
  turnId?: string;
}

export interface HydrateResult {
  nextSeq: number;
  /** Set when the log ended in a torn line that was cut off. */
  repaired: { droppedBytes: number } | null;
}

interface IndexEntry {
  offset: number;
  /** Highest seq of every record BEFORE `offset`. */
  hwBefore: number;
}

interface ChatLogState {
  path: string;
  fd: number | undefined;
  /** The next seq `allocate` hands out. */
  nextSeq: number;
  /** Highest seq any record in the file carries. */
  recordedHw: number;
  /**
   * Head of the latest assistant message in the file (`LAST_MESSAGE_HEAD`
   * characters), or null when it has none. Kept so a `chat.state` can say what
   * was said last without reading the log.
   */
  lastMessage: string | null;
  /** The seq of that message, or -1 when there is none. */
  lastMessageSeq: number;
  /** Who started the newest turn: read back from the log on hydrate, then kept as turns start. */
  turnOrigin?: 'user' | 'machine';
  /** Whether the file has its `log.start` record. */
  started: boolean;
  legacyUpTo: number | undefined;
  dirty: boolean;
  size: number;
  records: number;
  /** Running max seq, maintained alongside `index`. */
  indexHw: number;
  index: IndexEntry[] | undefined;
  /** The log size the saved index last described, so an unchanged log is not saved again. */
  savedAtSize: number | undefined;
  turn: { turnId: string; dedupe: Set<string> } | undefined;
  /** Turns started and not yet ended, by turn id, with the branch each runs on. */
  open: Map<string, string>;
  /** The turns a dead process left open, found when the log was loaded: the only ones a restart's resume may end. */
  inherited: Set<string>;
  /** Every localId the chat accepted a turn under, with the seq its user message was drawn at (none for a turn start alone). */
  localIds: Map<string, number | undefined> | undefined;
  /** Set when the log cannot be written; every append refuses with this. */
  broken: string | undefined;
  /** Branch of the last record written, for the flush-time reservation. */
  lastBranchId: string;
}

export class ChatLog {
  private readonly fs: ChatLogFs;
  private readonly chats = new Map<string, ChatLogState>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly batchMs: number;
  private recordListener: ((chatId: string, record: LogRecord) => void) | undefined;

  constructor(private readonly opts: ChatLogOptions) {
    this.fs = { ...nodeFs, ...(opts.fs ?? {}) } as ChatLogFs;
    this.batchMs = opts.fsyncBatchMs ?? FSYNC_BATCH_MS;
  }

  /**
   * Be told of every record once it is written, so what the log learns first
   * (a turn's start and end, among them one a restart closes) reaches the
   * server's record too. One listener; a throw from it is logged, never the
   * writer's problem.
   */
  onRecord(listener: (chatId: string, record: LogRecord) => void): void {
    this.recordListener = listener;
  }

  pathFor(chatId: string): string {
    return join(this.opts.chatDir(chatId), 'events.jsonl');
  }

  // -------------------------------------------------------------------------
  // Open / hydrate

  /**
   * Load a chat's position from its log without holding it open: repair a torn
   * tail and find the highest seq.
   * `floor` is the highest next-seq any other store remembers (meta.json, the
   * legacy `seq` file); the result never goes below it.
   */
  hydrate(chatId: string, floor: number): HydrateResult {
    const existing = this.chats.get(chatId);
    if (existing) {
      return {
        nextSeq: Math.max(existing.nextSeq, floor),
        repaired: null,
      };
    }
    const state = this.freshState(chatId, floor);
    this.chats.set(chatId, state);
    const hydrateStartedAt = performance.now();
    let repaired: HydrateResult['repaired'] = null;
    let openTurns: { turnId: string; branchId: string }[] = [];
    if (this.fs.existsSync(state.path)) {
      try {
        repaired = this.repairTail(chatId, state);
        const scan = this.scanTail(chatId, state);
        state.recordedHw = scan.hw;
        state.lastMessage = scan.lastMessage;
        state.lastMessageSeq = scan.lastMessageSeq;
        if (scan.turnOrigin !== undefined) state.turnOrigin = scan.turnOrigin;
        state.nextSeq = Math.max(state.nextSeq, scan.hw + 1);
        openTurns = scan.openTurns;
        const first = this.readFirstRecord(chatId, state);
        if (first) {
          state.started = first.rec.k === 'log.start';
          state.legacyUpTo = first.rec.k === 'log.start' ? first.rec.legacyUpTo : undefined;
          if (!state.started) {
            state.broken = 'the first record is not log.start';
            this.opts.logger.error(
              { chatId, path: state.path },
              'history log: first record is not log.start',
            );
          }
        }
      } catch (err) {
        state.broken = (err as Error).message;
        throw err;
      }
    }
    // Turns a dead process left open stay open (`openTurns`): the caller carries one on,
    // or ends each with `closeInterrupted`. Branches run turns side by side, so more
    // than one can be open when the host dies.
    if (!state.broken) {
      for (const open of openTurns) {
        state.open.set(open.turnId, open.branchId);
        state.inherited.add(open.turnId);
      }
    }
    const hydrateMs = Math.round(performance.now() - hydrateStartedAt);
    if (hydrateMs > SLOW_SCAN_MS) {
      this.opts.logger.warn(
        { chatId, tookMs: hydrateMs },
        'history log: hydrate blocked the event loop',
      );
    }
    return { nextSeq: state.nextSeq, repaired };
  }

  /** End a turn a dead process left open, as `interrupted`. */
  closeInterrupted(chatId: string, turn: { turnId: string; branchId: string }): void {
    this.append(
      chatId,
      { k: 'turn.end', outcome: 'interrupted' },
      { branchId: turn.branchId, sync: true, turnId: turn.turnId },
    );
  }

  private freshState(chatId: string, floor: number): ChatLogState {
    return {
      path: this.pathFor(chatId),
      fd: undefined,
      nextSeq: floor,
      recordedHw: -1,
      lastMessage: null,
      lastMessageSeq: -1,
      started: false,
      legacyUpTo: undefined,
      dirty: false,
      size: 0,
      records: 0,
      indexHw: -1,
      index: undefined,
      savedAtSize: undefined,
      turn: undefined,
      open: new Map(),
      inherited: new Set(),
      localIds: undefined,
      broken: undefined,
      lastBranchId: rootBranchId(chatId),
    };
  }

  private stateOf(chatId: string, floor = 0): ChatLogState {
    const s = this.chats.get(chatId);
    if (s) return s;
    this.hydrate(chatId, floor);
    return this.chats.get(chatId)!;
  }

  /**
   * Cut a torn last line off. A crash mid-write leaves at most one partial line
   * at the end (one write() per record); a last line that is in fact a whole
   * record merely missing its newline is kept.
   */
  private repairTail(chatId: string, state: ChatLogState): HydrateResult['repaired'] {
    const fd = this.fs.openSync(state.path, 'r+');
    try {
      const size = this.fs.fstatSync(fd).size;
      if (size === 0) return null;
      const last = Buffer.alloc(1);
      this.fs.readSync(fd, last, 0, 1, size - 1);
      if (last[0] === 0x0a) return null;
      // Find the last newline.
      let pos = size;
      let cut = 0;
      search: while (pos > 0) {
        const len = Math.min(READ_CHUNK, pos);
        const buf = Buffer.alloc(len);
        this.fs.readSync(fd, buf, 0, len, pos - len);
        for (let i = len - 1; i >= 0; i--) {
          if (buf[i] === 0x0a) {
            cut = pos - len + i + 1;
            break search;
          }
        }
        pos -= len;
      }
      const tail = Buffer.alloc(size - cut);
      this.fs.readSync(fd, tail, 0, tail.length, cut);
      if (parseRecord(tail.toString('utf8')) !== null) {
        this.fs.writeSync(fd, '\n', size);
        this.fs.fsyncSync(fd);
        return null;
      }
      this.fs.ftruncateSync(fd, cut);
      this.fs.fsyncSync(fd);
      this.opts.logger.warn(
        { chatId, path: state.path, droppedBytes: size - cut },
        'history log: cut a torn last record left by an unclean shutdown',
      );
      return { droppedBytes: size - cut };
    } finally {
      this.fs.closeSync(fd);
    }
  }

  /**
   * Walk the log backwards far enough to know its high-water seq and whether
   * its last turn was left open.
   *
   * Every non-`event` record carries the high-water seq of the moment it was
   * written, and an `event` after it either took a fresh (higher) seq or
   * finalised one reserved earlier (lower) — so the max over the lines up to
   * and including the last non-event record is the high-water of the file.
   * The walk continues to the last turn boundary to learn whether a turn is
   * still open.
   */
  private scanTail(
    chatId: string,
    state: ChatLogState,
  ): {
    hw: number;
    /** Every turn started and never ended, newest first. */
    openTurns: { turnId: string; branchId: string }[];
    /** Head of the latest user/assistant message, or null. */
    lastMessage: string | null;
    /** The seq of that message, or -1. */
    lastMessageSeq: number;
    /** Who started the newest turn, when the log has one. */
    turnOrigin: 'user' | 'machine' | undefined;
  } {
    let hw = -1;
    let lastMessage: string | null = null;
    let lastMessageSeq = -1;
    // The Manager take machine turns (a digest of finished chats):
    // their reply to one is not news, so it is not the message a chat is unread
    // from. Found by walking back to the turn's own `turn.start`.
    const special = isReservedSpecialThread(chatId);
    let candidate = -1;
    let hwSettled = false;
    const openTurns: { turnId: string; branchId: string }[] = [];
    // Turns whose end was seen and whose start is still further back.
    const endedAwaitingStart = new Set<string>();
    let lastStartWasOpen = false;
    // The newest turn's start, or the log's start: the walk reaches it before it stops.
    let turnStartFound = false;
    let turnOrigin: 'user' | 'machine' | undefined;
    this.walkBackwards(chatId, state, (rec) => {
      if (lastMessage === null) {
        lastMessage = messageHead(rec);
        if (lastMessage !== null && !special) lastMessageSeq = rec.seq;
      }
      if (special && lastMessageSeq < 0) {
        if (candidate < 0) {
          if (messageHead(rec) !== null) candidate = rec.seq;
        } else if (rec.rec.k === 'turn.start') {
          if (rec.rec.origin !== 'machine') lastMessageSeq = candidate;
          candidate = -1;
        }
      }
      if (!hwSettled) {
        hw = Math.max(hw, rec.seq);
        if (rec.rec.k !== 'event') hwSettled = true;
      }
      if (rec.rec.k === 'turn.end' && rec.turnId) endedAwaitingStart.add(rec.turnId);
      else if (rec.rec.k === 'turn.start' && rec.turnId) {
        if (endedAwaitingStart.delete(rec.turnId)) lastStartWasOpen = false;
        else {
          openTurns.push({ turnId: rec.turnId, branchId: rec.branchId });
          lastStartWasOpen = true;
        }
      }
      if (rec.rec.k === 'turn.start' && !turnStartFound) turnOrigin = rec.rec.origin;
      if (rec.rec.k === 'turn.start' || rec.rec.k === 'log.start') turnStartFound = true;
      return !(
        hwSettled &&
        turnStartFound &&
        endedAwaitingStart.size === 0 &&
        !lastStartWasOpen &&
        lastMessage !== null &&
        (!special || lastMessageSeq >= 0)
      );
    });
    // A reply with no turn record before it (the start of the log) is counted.
    if (special && lastMessageSeq < 0 && candidate >= 0) lastMessageSeq = candidate;
    return { hw, openTurns, lastMessage, lastMessageSeq, turnOrigin };
  }

  private walkBackwards(
    chatId: string,
    state: ChatLogState,
    visit: (rec: LogRecord) => boolean,
  ): void {
    const fd = this.fs.openSync(state.path, 'r');
    try {
      const size = this.fs.fstatSync(fd).size;
      state.size = size;
      let pos = size;
      let carry = Buffer.alloc(0);
      while (pos > 0) {
        const len = Math.min(READ_CHUNK, pos);
        const buf = Buffer.alloc(len);
        this.fs.readSync(fd, buf, 0, len, pos - len);
        pos -= len;
        const joined = Buffer.concat([buf, carry]);
        // Complete lines are the ones after a newline in this buffer; the
        // bytes before the first newline carry into the next (earlier) chunk,
        // so a multi-byte character split at a chunk edge is never decoded.
        let end = joined.length;
        for (let i = joined.length - 1; i >= 0; i--) {
          if (joined[i] !== 0x0a) continue;
          if (end > i + 1) {
            const line = joined.subarray(i + 1, end).toString('utf8');
            const rec = this.parseOrSkip(chatId, line);
            if (rec !== null && !visit(rec)) return;
          }
          end = i;
        }
        carry = Buffer.from(joined.subarray(0, end));
      }
      if (carry.length > 0) {
        const rec = this.parseOrSkip(chatId, carry.toString('utf8'));
        if (rec !== null) visit(rec);
      }
    } finally {
      this.fs.closeSync(fd);
    }
  }

  private readFirstRecord(chatId: string, state: ChatLogState): LogRecord | null {
    const fd = this.fs.openSync(state.path, 'r');
    try {
      let pos = 0;
      let acc = '';
      for (;;) {
        const buf = Buffer.alloc(READ_CHUNK);
        const n = this.fs.readSync(fd, buf, 0, READ_CHUNK, pos);
        if (n === 0) return acc.length > 0 ? this.parseOrSkip(chatId, acc) : null;
        pos += n;
        acc += buf.subarray(0, n).toString('utf8');
        const nl = acc.indexOf('\n');
        if (nl >= 0) return this.parseOrSkip(chatId, acc.slice(0, nl));
      }
    } finally {
      this.fs.closeSync(fd);
    }
  }

  /**
   * A line that does not parse is skipped, loudly in the host log: one
   * damaged record must not make the whole chat unreadable, and its raw JSON
   * must never reach the person reading the chat.
   */
  private parseOrSkip(chatId: string, line: string): LogRecord | null {
    const rec = parseRecord(line);
    if (rec === null) {
      this.opts.logger.error(
        { chatId, preview: line.slice(0, 120), bytes: Buffer.byteLength(line, 'utf8') },
        'history log: skipped a corrupt record',
      );
    }
    return rec;
  }

  // -------------------------------------------------------------------------
  // Seq authority

  /** The seq `allocate` will hand out next. */
  nextSeq(chatId: string): number {
    return this.stateOf(chatId).nextSeq;
  }

  /** Head of the chat's latest user/assistant message, or null when it has none. */
  lastMessage(chatId: string): string | null {
    return this.stateOf(chatId).lastMessage;
  }

  /** Who started the chat's newest turn, or undefined when it has run none. */
  turnOrigin(chatId: string): 'user' | 'machine' | undefined {
    return this.stateOf(chatId).turnOrigin;
  }

  /** The seq of the chat's latest agent message, or -1 when it has none. */
  lastMessageSeq(chatId: string): number {
    return this.stateOf(chatId).lastMessageSeq;
  }

  /** The highest seq any record of the chat carries, or -1 when it has none. */
  recordedHighWater(chatId: string): number {
    return this.stateOf(chatId).recordedHw;
  }

  /**
   * Hand out the chat's next seq. `floor` is what the caller believes the next
   * seq to be; the log never goes below it. The first allocation of a chat
   * that has no log yet starts the log, marking every earlier seq as legacy.
   */
  allocate(chatId: string, floor: number, branchId: string): number {
    const state = this.stateOf(chatId, floor);
    state.nextSeq = Math.max(state.nextSeq, floor);
    this.ensureStarted(chatId, state, branchId);
    return state.nextSeq++;
  }

  /** Record that `seq` was handed out before the record carrying it exists. */
  reserve(chatId: string, seq: number, branchId: string): void {
    this.append(chatId, { k: 'seq.reserve' }, { branchId, seq });
  }

  private ensureStarted(chatId: string, state: ChatLogState, branchId: string): void {
    if (state.started) return;
    if (state.broken) throw new HistoryWriteError(chatId, state.broken);
    state.started = true;
    state.legacyUpTo = state.nextSeq;
    this.writeRecord(chatId, state, {
      v: CHAT_LOG_VERSION,
      seq: state.nextSeq - 1,
      at: this.opts.now(),
      branchId,
      rec: { k: 'log.start', legacyUpTo: state.nextSeq },
    });
    this.fsyncState(chatId, state);
  }

  /** Seqs below this were emitted before the log existed. Undefined: no log yet. */
  legacyUpTo(chatId: string): number | undefined {
    return this.stateOf(chatId).legacyUpTo;
  }

  // -------------------------------------------------------------------------
  // Turns

  beginTurn(chatId: string, turnId: string): void {
    this.stateOf(chatId).turn = { turnId, dedupe: new Set() };
  }

  /**
   * Events logged since the last `turn.start`: the turn a restart left running
   * and the new host carries on.
   */
  openTurnEvents(chatId: string): Array<{ record: LogRecord; event: LoggedEvent }> {
    // The last turn start is nearly always close to the end: read a little and widen only if it is not there.
    let records: LogRecord[] = [];
    let start = -1;
    for (let n = INDEX_STRIDE; ; n *= 8) {
      records = this.readTail(chatId, n);
      records.forEach((r, i) => {
        if (r.rec.k === 'turn.start') start = i;
      });
      if (start >= 0 || records.length < n) break;
    }
    if (start < 0) return [];
    const out: Array<{ record: LogRecord; event: LoggedEvent }> = [];
    for (const record of records.slice(start)) {
      if (record.rec.k === 'event') out.push({ record, event: record.rec.event });
    }
    return out;
  }

  /** Mark a record as already logged by the open turn, so a re-send of it is dropped. */
  seedDedupe(chatId: string, key: string): void {
    this.stateOf(chatId).turn?.dedupe.add(key);
  }

  /** The chat's open turn is over; a `turnId` that is not the open one leaves it be. */
  endTurn(chatId: string, turnId?: string): void {
    const s = this.chats.get(chatId);
    if (s && (turnId === undefined || s.turn?.turnId === turnId)) s.turn = undefined;
  }

  /** The turns the log holds open: started, not ended. */
  openTurns(chatId: string): { turnId: string; branchId: string }[] {
    const open = this.chats.get(chatId)?.open;
    return open ? [...open].map(([turnId, branchId]) => ({ turnId, branchId })) : [];
  }

  /**
   * The turns the previous process left open and nothing has ended since. A turn this
   * process started is open too, but it is not left over: a restart's resume must
   * never end it.
   */
  leftOpenTurns(chatId: string): { turnId: string; branchId: string }[] {
    const inherited = this.chats.get(chatId)?.inherited;
    return this.openTurns(chatId).filter((t) => inherited?.has(t.turnId));
  }

  currentTurnId(chatId: string): string | undefined {
    return this.chats.get(chatId)?.turn?.turnId;
  }

  // -------------------------------------------------------------------------
  // Append

  /**
   * Append one record. Returns false when `dedupeKey` names a record the open
   * turn already logged (the harness sent the same thing twice). Throws
   * `HistoryWriteError` when the record cannot be written.
   */
  append(chatId: string, body: LogRecordBody, o: AppendOptions): boolean {
    const state = this.stateOf(chatId);
    if (state.broken) throw new HistoryWriteError(chatId, state.broken);
    const tid = o.turnId ?? state.turn?.turnId;
    if (o.dedupeKey !== undefined && state.turn && tid === state.turn.turnId) {
      if (state.turn.dedupe.has(o.dedupeKey)) return false;
      state.turn.dedupe.add(o.dedupeKey);
    }
    this.ensureStarted(chatId, state, o.branchId);
    const stored: LogRecordBody =
      body.k === 'event' ? { k: 'event', event: this.externalize(chatId, body.event) } : body;
    const record: LogRecord = {
      v: CHAT_LOG_VERSION,
      seq: o.seq ?? state.nextSeq - 1,
      at: this.opts.now(),
      branchId: o.branchId,
      ...(tid !== undefined ? { turnId: tid } : {}),
      ...(o.nativeRef !== undefined ? { nativeRef: o.nativeRef } : {}),
      rec: stored,
    };
    const parsed = LogRecord.safeParse(record);
    if (!parsed.success) {
      throw new HistoryWriteError(
        chatId,
        `record does not match the log schema: ${parsed.error.message}`,
      );
    }
    this.writeRecord(chatId, state, record);
    if (state.localIds) collectLocalIds(record, state.localIds);
    // The listener (the host outbox) hears of the record BEFORE the slow
    // fsync: a host killed during the fsync has the record on disk (the write
    // is done) and so must have it owed to the server, or the server holds a
    // turn open that the log shows ended.
    if (this.recordListener) {
      try {
        this.recordListener(chatId, record);
      } catch (err) {
        this.opts.logger.error(
          { chatId, k: record.rec.k, err: (err as Error).message },
          'history log: a record listener failed',
        );
      }
    }
    if (o.sync) this.fsyncState(chatId, state);
    else this.markDirty(state);
    return true;
  }

  private writeRecord(chatId: string, state: ChatLogState, record: LogRecord): void {
    const buf = Buffer.from(`${JSON.stringify(record)}\n`, 'utf8');
    try {
      if (state.fd === undefined) {
        this.fs.mkdirSync(dirname(state.path), { recursive: true });
        state.fd = this.fs.openSync(state.path, 'a');
        state.size = this.fs.fstatSync(state.fd).size;
      }
      const offset = state.size;
      let n: number;
      try {
        n = this.fs.writeSync(state.fd, buf, 0, buf.length, null);
        if (n !== buf.length) {
          throw new Error(`short write: ${n} of ${buf.length} bytes`);
        }
      } catch (err) {
        // Part of the record may be on disk (a full disk writes what fits).
        // Left there, the next record is appended straight after it and the
        // two read back as one unparseable line, losing a record that was
        // written whole. Cut the file back to where this record began; if
        // even that fails the log is not in a state to append to.
        try {
          this.fs.ftruncateSync(state.fd, offset);
        } catch (cutErr) {
          state.broken = `a failed write could not be undone: ${(cutErr as Error).message}`;
        }
        throw err;
      }
      state.size += n;
      state.lastBranchId = record.branchId;
      state.recordedHw = Math.max(state.recordedHw, record.seq);
      const said = messageHead(record);
      if (record.rec.k === 'turn.start') {
        state.turnOrigin = record.rec.origin;
        if (record.turnId !== undefined) state.open.set(record.turnId, record.branchId);
      } else if (record.rec.k === 'turn.end' && record.turnId !== undefined) {
        state.open.delete(record.turnId);
      }
      if (said !== null) {
        state.lastMessage = said;
        if (!(isReservedSpecialThread(chatId) && state.turnOrigin === 'machine')) {
          state.lastMessageSeq = record.seq;
        }
      }
      if (state.index) {
        if (state.records % INDEX_STRIDE === 0) {
          state.index.push({ offset, hwBefore: state.indexHw });
        }
        state.indexHw = Math.max(state.indexHw, record.seq);
      }
      state.records++;
    } catch (err) {
      if (err instanceof HistoryWriteError) throw err;
      throw new HistoryWriteError(chatId, (err as Error).message);
    }
  }

  private fsyncState(chatId: string, state: ChatLogState): void {
    if (state.fd === undefined) return;
    try {
      this.fs.fsyncSync(state.fd);
      state.dirty = false;
    } catch (err) {
      throw new HistoryWriteError(chatId, `fsync failed: ${(err as Error).message}`);
    }
  }

  private markDirty(state: ChatLogState): void {
    state.dirty = true;
    if (this.timer !== undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      try {
        this.flush();
      } catch (err) {
        this.opts.logger.error({ err }, 'history log: batched fsync failed');
      }
    }, this.batchMs);
    this.timer.unref?.();
  }

  /**
   * Make everything written so far durable: record the high-water mark of any
   * seq handed out without a record yet, then fsync every chat with unsynced
   * records.
   */
  flush(): void {
    const failures: string[] = [];
    for (const [chatId, state] of this.chats) {
      try {
        if (state.started && !state.broken && state.nextSeq - 1 > state.recordedHw) {
          this.writeRecord(chatId, state, {
            v: CHAT_LOG_VERSION,
            seq: state.nextSeq - 1,
            at: this.opts.now(),
            branchId: state.lastBranchId,
            rec: { k: 'seq.reserve' },
          });
          state.dirty = true;
        }
        if (state.dirty) this.fsyncState(chatId, state);
      } catch (err) {
        failures.push(`${chatId}: ${(err as Error).message}`);
      }
    }
    if (failures.length > 0) throw new Error(`history flush failed — ${failures.join('; ')}`);
  }

  /** Whether this log is holding anything for the chat (an index or a descriptor). */
  isOpen(chatId: string): boolean {
    return this.chats.has(chatId);
  }

  /** Flush and release one chat's descriptor (the chat is being removed). */
  close(chatId: string): void {
    const state = this.chats.get(chatId);
    if (!state) return;
    if (state.fd !== undefined) {
      if (state.dirty) this.fsyncState(chatId, state);
      this.fs.closeSync(state.fd);
      state.fd = undefined;
    }
    this.saveIndex(chatId, state);
    this.chats.delete(chatId);
  }

  /** Flush everything and release every descriptor (shutdown). */
  closeAll(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    let firstErr: unknown;
    try {
      this.flush();
    } catch (err) {
      firstErr = err;
    }
    for (const [chatId, state] of this.chats.entries()) {
      if (state.fd !== undefined) this.fs.closeSync(state.fd);
      state.fd = undefined;
      this.saveIndex(chatId, state);
    }
    this.chats.clear();
    if (firstErr !== undefined) throw firstErr;
  }

  // -------------------------------------------------------------------------
  // Blobs

  private blobPath(sha: string): string {
    return join(this.opts.blobsDir, 'sha256', sha.slice(0, 2), sha.slice(2));
  }

  /**
   * Move a tool result's bulk into the blob store, in two passes.
   *
   * 1. EVERY inline base64 image becomes a blob reference, whatever it weighs.
   *    Images are the single biggest thing in a chat log — 1,507 of them
   *    across this host's chats carry 317 MB of base64 — and a transcript
   *    has no use for the bytes: it renders an `<img>` pointing at the blob.
   *    Their pixel size is read from the header here, once, so the surface can
   *    reserve the right box instead of reflowing when the picture lands.
   * 2. What is LEFT, if still over the inline limit, becomes one blob for the
   *    whole result, as before. Pass 1 runs first precisely so an image-
   *    carrying result usually drops under the limit and keeps its structure,
   *    leaving the picture visible without opening the row.
   *
   * Idempotent: a result that already holds references is returned untouched,
   * so re-externalising a record read back off the log is free.
   */
  private externalize(chatId: string, event: LoggedEvent): LoggedEvent {
    if (event.type !== 'chat.tool_result') return event;
    const result = event.result;
    if (isBlobRef(result)) return event;
    const deimaged = this.externalizeImages(chatId, result);
    const json = JSON.stringify(deimaged ?? null);
    const bytes = Buffer.byteLength(json, 'utf8');
    if (bytes <= BLOB_INLINE_LIMIT_BYTES) {
      return deimaged === result ? event : { ...event, result: deimaged };
    }
    const ref = this.writeBlob(chatId, json, bytes, previewOf(deimaged));
    return { ...event, result: ref };
  }

  /**
   * Swap every `{ type: 'image', source: { type: 'base64' } }` block for a
   * blob reference, leaving every other block exactly as it was. Returns the
   * ORIGINAL value by identity when there was nothing to swap, so the caller
   * can tell a rewrite from a no-op without comparing deeply.
   */
  private externalizeImages(chatId: string, result: unknown): unknown {
    if (!hasInlineImage(result)) return result;
    const blocks = Array.isArray(result) ? result : [result];
    const swapped = blocks.map((block) => {
      if (typeof block !== 'object' || block === null) return block;
      const b = block as {
        type?: unknown;
        source?: { type?: unknown; media_type?: unknown; data?: unknown };
      };
      if (b.type !== 'image' || b.source?.type !== 'base64') return block;
      const data = b.source.data;
      if (typeof data !== 'string') return block;
      const mediaType =
        typeof b.source.media_type === 'string' ? b.source.media_type : 'application/octet-stream';
      const raw = Buffer.from(data, 'base64');
      const source = this.writeBinaryBlob(chatId, raw, mediaType);
      return { ...(block as object), source };
    });
    return Array.isArray(result) ? swapped : swapped[0];
  }

  private writeBlob(chatId: string, json: string, bytes: number, preview: string): BlobRef {
    const sha = this.putBlob(chatId, Buffer.from(json, 'utf8'));
    return { $blob: sha, bytes, mime: 'application/json', preview };
  }

  /**
   * An image's raw decoded bytes in the blob store, described by the source
   * block that replaces it. Stored decoded (not base64, not JSON-wrapped) so
   * `GET /api/chats/:id/blob/:sha` can hand the file straight to an `<img>`
   * with the right `Content-Type` and no re-encoding anywhere on the path.
   */
  private writeBinaryBlob(chatId: string, raw: Buffer, mediaType: string): BlobImageSource {
    const sha = this.putBlob(chatId, raw, mediaType);
    const size = imageSize(raw);
    return {
      type: 'blob',
      $blob: sha,
      media_type: mediaType,
      bytes: raw.length,
      ...(size === undefined ? {} : { width: size.width, height: size.height }),
    };
  }

  /**
   * Content-address `raw` and store it, with a `.meta` sidecar naming its
   * media type so a later reader serving the file by sha alone knows what it
   * is. Returns the sha. Already-stored content is left alone: the sha IS the
   * bytes, so a second write would be byte-identical.
   *
   * A blob written before the sidecar existed has none, and is JSON — see
   * `blobMime`. That is a format version, not a guess.
   */
  private putBlob(chatId: string, raw: Buffer, mediaType = 'application/json'): string {
    const sha = createHash('sha256').update(raw).digest('hex');
    const path = this.blobPath(sha);
    try {
      if (!this.fs.existsSync(path)) {
        this.fs.mkdirSync(dirname(path), { recursive: true });
        this.writeFileAtomic(
          `${path}.meta`,
          Buffer.from(JSON.stringify({ mime: mediaType }), 'utf8'),
        );
        this.writeFileAtomic(path, raw);
      }
    } catch (err) {
      throw new HistoryWriteError(chatId, `blob ${sha}: ${(err as Error).message}`);
    }
    return sha;
  }

  /** Write `buf` to `path` via a temp file + rename, fsynced before the rename. */
  private writeFileAtomic(path: string, buf: Buffer): void {
    const tmp = `${path}.${process.pid}.tmp`;
    const fd = this.fs.openSync(tmp, 'w');
    try {
      const n = this.fs.writeSync(fd, buf, 0, buf.length, 0);
      if (n !== buf.length) throw new Error(`short blob write: ${n} of ${buf.length} bytes`);
      this.fs.fsyncSync(fd);
    } finally {
      this.fs.closeSync(fd);
    }
    this.fs.renameSync(tmp, path);
  }

  /** The value a blob reference stands for. */
  readBlob(ref: BlobRef): unknown {
    return JSON.parse(this.fs.readFileSync(this.blobPath(ref.$blob), 'utf8') as string) as unknown;
  }

  /**
   * A tool result with every blob reference in it put back — the whole-result
   * kind AND the per-block image kind — so a caller that needs the real
   * content gets exactly what the tool returned.
   *
   * This is the opposite of what replay does, and deliberately a separate
   * path: a harness switch rebuilding a native session, and an agent reading
   * its own history, need the bytes; a transcript being drawn does not.
   * Losing images here would silently drop pictures out of a chat's context
   * the first time it changed harness.
   */
  rehydrate(result: unknown): unknown {
    // A whole-result blob was written AFTER the image pass, so what it holds
    // can still carry per-image references.
    const value = isBlobRef(result) ? this.readBlob(result) : result;
    let changed = false;
    const blocks = (Array.isArray(value) ? value : [value]).map((block) => {
      if (typeof block !== 'object' || block === null) return block;
      const b = block as {
        type?: unknown;
        source?: { type?: unknown; $blob?: unknown; media_type?: unknown };
      };
      if (b.type !== 'image' || b.source?.type !== 'blob') return block;
      const sha = b.source.$blob;
      if (typeof sha !== 'string') return block;
      const stored = this.readBlobBytes(sha);
      if (stored === null) return block;
      changed = true;
      return {
        ...(block as object),
        source: {
          type: 'base64',
          media_type: typeof b.source.media_type === 'string' ? b.source.media_type : stored.mime,
          data: stored.bytes.toString('base64'),
        },
      };
    });
    if (!changed) return value;
    return Array.isArray(value) ? blocks : blocks[0];
  }

  /**
   * A stored blob's raw bytes and media type, for serving it by sha. `null`
   * when this host does not hold that sha, which is a 404, not an error.
   */
  readBlobBytes(sha: string): { bytes: Buffer; mime: string } | null {
    const path = this.blobPath(sha);
    if (!this.fs.existsSync(path)) return null;
    return { bytes: this.fs.readFileSync(path) as Buffer, mime: this.blobMime(path) };
  }

  /**
   * The media type recorded beside a blob. Blobs written before the sidecar
   * existed have no `.meta` and are always the JSON of a tool result, which is
   * what the old `writeBlob` wrote and the only thing it wrote.
   */
  private blobMime(path: string): string {
    const metaPath = `${path}.meta`;
    if (!this.fs.existsSync(metaPath)) return 'application/json';
    const parsed = JSON.parse(this.fs.readFileSync(metaPath, 'utf8') as string) as {
      mime?: unknown;
    };
    return typeof parsed.mime === 'string' ? parsed.mime : 'application/json';
  }

  // -------------------------------------------------------------------------
  // Read

  /**
   * Every record, in file order, starting at the first record that could carry
   * a seq >= `minSeq` (found through the sparse index; records before that
   * point may still be returned, so callers filter by seq themselves).
   */
  read(chatId: string, minSeq = -1): LogRecord[] {
    const state = this.stateOf(chatId);
    if (!this.fs.existsSync(state.path)) return [];
    this.ensureIndex(chatId, state);
    let start = 0;
    for (const entry of state.index!) {
      if (entry.hwBefore < minSeq) start = entry.offset;
      else break;
    }
    const out: LogRecord[] = [];
    this.forEachLine(chatId, state.path, start, (line) => {
      const rec = this.parseOrSkip(chatId, line);
      if (rec !== null) out.push(rec);
    });
    return out;
  }

  /** Logged events with seq >= `minSeq`, tool results read back out of the blob store. */
  readEvents(chatId: string, minSeq = -1): Array<{ record: LogRecord; event: LoggedEvent }> {
    const out: Array<{ record: LogRecord; event: LoggedEvent }> = [];
    for (const record of this.read(chatId, minSeq)) {
      if (record.rec.k !== 'event' || record.seq < minSeq) continue;
      const ev = record.rec.event;
      out.push({
        record,
        event: ev.type === 'chat.tool_result' ? { ...ev, result: this.rehydrate(ev.result) } : ev,
      });
    }
    return out;
  }

  private indexPath(state: ChatLogState): string {
    return `${state.path}.idx`;
  }

  /**
   * The index saved beside the log, if it still describes the log's first
   * `size` bytes. The log only ever grows, so a saved index is the start of the
   * right one: what it lacks is what was appended since. A file shorter than
   * the saved size, or whose bytes just before it differ, was cut or rewritten
   * and the saved index is not used.
   */
  private loadSavedIndex(chatId: string, state: ChatLogState): SavedIndex | null {
    const path = this.indexPath(state);
    if (!this.fs.existsSync(path)) return null;
    try {
      const saved = JSON.parse(this.fs.readFileSync(path, 'utf8') as string) as SavedIndex;
      if (saved.v !== SAVED_INDEX_VERSION || saved.stride !== INDEX_STRIDE) return null;
      if (!Number.isInteger(saved.size) || saved.size <= 0 || !Array.isArray(saved.index))
        return null;
      const fd = this.fs.openSync(state.path, 'r');
      try {
        if (this.fs.fstatSync(fd).size < saved.size) return null;
        const len = Math.min(saved.size, INDEX_CHECK_BYTES);
        const buf = Buffer.alloc(len);
        this.fs.readSync(fd, buf, 0, len, saved.size - len);
        if (buf[len - 1] !== 0x0a || buf.toString('base64') !== saved.tail) return null;
      } finally {
        this.fs.closeSync(fd);
      }
      return saved;
    } catch (err) {
      this.opts.logger.warn(
        { chatId, path, err: (err as Error).message },
        'history log: the saved index is unreadable; scanning the whole log',
      );
      return null;
    }
  }

  /** Save the index for the next start. It can be rebuilt, so a failure is logged and nothing more. */
  private saveIndex(chatId: string, state: ChatLogState): void {
    if (!state.index || state.records === 0 || state.savedAtSize === state.size) return;
    try {
      const len = Math.min(state.size, INDEX_CHECK_BYTES);
      const buf = Buffer.alloc(len);
      const fd = this.fs.openSync(state.path, 'r');
      try {
        this.fs.readSync(fd, buf, 0, len, state.size - len);
      } finally {
        this.fs.closeSync(fd);
      }
      const saved: SavedIndex = {
        v: SAVED_INDEX_VERSION,
        stride: INDEX_STRIDE,
        size: state.size,
        records: state.records,
        indexHw: state.indexHw,
        index: state.index,
        tail: buf.toString('base64'),
      };
      this.writeFileAtomic(this.indexPath(state), Buffer.from(JSON.stringify(saved), 'utf8'));
      state.savedAtSize = state.size;
    } catch (err) {
      this.opts.logger.warn(
        { chatId, err: (err as Error).message },
        'history log: the index could not be saved; the next start scans the whole log',
      );
    }
  }

  private ensureIndex(chatId: string, state: ChatLogState): void {
    if (state.index) return;
    const startedAt = performance.now();
    const saved = this.loadSavedIndex(chatId, state);
    const index: IndexEntry[] = saved ? [...saved.index] : [];
    let hw = saved ? saved.indexHw : -1;
    let records = saved ? saved.records : 0;
    let size = saved ? saved.size : 0;
    this.forEachLine(chatId, state.path, size, (line, offset) => {
      size = offset + Buffer.byteLength(line, 'utf8') + 1;
      const rec = this.parseOrSkip(chatId, line);
      if (rec === null) return;
      if (records % INDEX_STRIDE === 0) index.push({ offset, hwBefore: hw });
      hw = Math.max(hw, rec.seq);
      records++;
    });
    state.index = index;
    state.indexHw = hw;
    state.records = records;
    if (state.fd === undefined) state.size = size;
    if (saved && size === saved.size) state.savedAtSize = size;
    const tookMs = Math.round(performance.now() - startedAt);
    if (tookMs > SLOW_SCAN_MS) {
      this.opts.logger.warn(
        { chatId, tookMs, records, bytes: size, fromSavedIndex: saved !== null },
        'history log: indexing blocked the event loop',
      );
    }
    this.saveIndex(chatId, state);
  }

  /**
   * The last `n` records, read from near the end of the log through the index
   * rather than from its first byte.
   */
  readTail(chatId: string, n: number): LogRecord[] {
    const state = this.stateOf(chatId);
    if (!this.fs.existsSync(state.path)) return [];
    this.ensureIndex(chatId, state);
    const idx = state.index!;
    const from = Math.max(0, idx.length - (Math.ceil(n / INDEX_STRIDE) + 1));
    const start = idx[from]?.offset ?? 0;
    const out: LogRecord[] = [];
    this.forEachLine(chatId, state.path, start, (line) => {
      const rec = this.parseOrSkip(chatId, line);
      if (rec !== null) out.push(rec);
    });
    return out.slice(-n);
  }

  private forEachLine(
    chatId: string,
    path: string,
    start: number,
    visit: (line: string, offset: number) => void,
  ): void {
    const fd = this.fs.openSync(path, 'r');
    try {
      let pos = start;
      let carry = Buffer.alloc(0);
      let carryOffset = start;
      for (;;) {
        const buf = Buffer.alloc(READ_CHUNK);
        const n = this.fs.readSync(fd, buf, 0, READ_CHUNK, pos);
        if (n === 0) break;
        pos += n;
        const joined =
          carry.length > 0 ? Buffer.concat([carry, buf.subarray(0, n)]) : buf.subarray(0, n);
        let lineStart = 0;
        for (let i = 0; i < joined.length; i++) {
          if (joined[i] !== 0x0a) continue;
          if (i > lineStart) {
            visit(joined.subarray(lineStart, i).toString('utf8'), carryOffset + lineStart);
          }
          lineStart = i + 1;
        }
        carry = Buffer.from(joined.subarray(lineStart));
        carryOffset += lineStart;
      }
      if (carry.length > 0) {
        throw new Error(
          `history log for ${chatId} ends without a newline at offset ${carryOffset}`,
        );
      }
    } finally {
      this.fs.closeSync(fd);
    }
  }

  /**
   * Every localId this chat has accepted a turn under — on user messages and
   * on turn starts — so a surface redelivering one after a restart is still
   * recognised as a redelivery.
   */
  /** The seq the user's message of the turn sent under `localId` was drawn at, or undefined if it never was. */
  drawnSeqOf(chatId: string, localId: string): number | undefined {
    return this.localIdIndex(chatId).get(localId);
  }

  /**
   * The user turn drawn at `userSeq`, as the record holds it: whether the agent produced anything for it (so the
   * provider has it and carries it on), and whether it is still the chat's newest turn.
   */
  turnTaken(chatId: string, userSeq: number): { taken: boolean; newest: boolean } {
    let taken = false;
    for (const { event } of this.readEvents(chatId, userSeq)) {
      if (event.seq === userSeq) continue;
      if (event.type === 'chat.message' && event.role === 'user' && event.retryOfSeq !== userSeq)
        return { taken, newest: false };
      if (event.type === 'chat.tool_call' || event.type === 'chat.tool_result') taken = true;
      else if (event.type === 'chat.message' && event.role === 'assistant') taken = true;
    }
    return { taken, newest: true };
  }

  /** How the turn sent under `localId` ended, from the log's turn end: the one record of a turn being over. */
  turnOutcome(chatId: string, localId: string): string | undefined {
    const state = this.stateOf(chatId);
    if (!this.fs.existsSync(state.path)) return undefined;
    const outcomes = new Map<string, string>();
    let outcome: string | undefined;
    this.walkBackwards(chatId, state, (rec) => {
      if (rec.rec.k === 'turn.end' && rec.turnId) outcomes.set(rec.turnId, rec.rec.outcome);
      else if (rec.rec.k === 'turn.start' && rec.rec.localId === localId && rec.turnId) {
        outcome = outcomes.get(rec.turnId);
        return false;
      }
      return true;
    });
    return outcome;
  }

  /** Whether the turn sent under `localId` ended in a way that finished it (completed or stopped). */
  turnFinished(chatId: string, localId: string): boolean {
    const outcome = this.turnOutcome(chatId, localId);
    return outcome === 'completed' || outcome === 'stopped';
  }

  localIds(chatId: string): Set<string> {
    return new Set(this.localIdIndex(chatId).keys());
  }

  private localIdIndex(chatId: string): Map<string, number | undefined> {
    const state = this.stateOf(chatId);
    if (!state.localIds) {
      const ids = new Map<string, number | undefined>();
      for (const rec of this.read(chatId)) collectLocalIds(rec, ids);
      state.localIds = ids;
    }
    return state.localIds;
  }
}

/** How much of a message `ChatLog.lastMessage` keeps. */
const LAST_MESSAGE_HEAD = 2000;

/** The head of an assistant message record's text, or null for any other record. */
function messageHead(record: LogRecord): string | null {
  const r = record.rec;
  if (r.k !== 'event' || r.event.type !== 'chat.message') return null;
  if (r.event.role !== 'assistant' || r.event.content.trim() === '') return null;
  return r.event.content.slice(0, LAST_MESSAGE_HEAD);
}

function collectLocalIds(record: LogRecord, into: Map<string, number | undefined>): void {
  const r = record.rec;
  if (r.k === 'turn.start' && r.localId !== undefined) {
    if (!into.has(r.localId)) into.set(r.localId, undefined);
  } else if (
    r.k === 'event' &&
    r.event.type === 'chat.message' &&
    r.event.role === 'user' &&
    r.event.localId !== undefined
  ) {
    if (into.get(r.event.localId) === undefined) into.set(r.event.localId, r.event.seq);
  }
}

function parseRecord(line: string): LogRecord | null {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  const parsed = LogRecord.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function isBlobRef(v: unknown): v is BlobRef {
  return (
    typeof v === 'object' &&
    v !== null &&
    typeof (v as { $blob?: unknown }).$blob === 'string' &&
    typeof (v as { bytes?: unknown }).bytes === 'number'
  );
}

function hasInlineImage(result: unknown): boolean {
  const blocks = Array.isArray(result) ? result : [result];
  return blocks.some((b) => {
    if (typeof b !== 'object' || b === null) return false;
    const block = b as { type?: unknown; source?: { type?: unknown } };
    return block.type === 'image' && block.source?.type === 'base64';
  });
}

function previewOf(result: unknown): string {
  if (typeof result === 'string') return cutAt(result, PREVIEW_CHARS);
  const blocks = Array.isArray(result) ? result : [result];
  const parts: string[] = [];
  for (const b of blocks) {
    if (typeof b !== 'object' || b === null) continue;
    const block = b as { type?: unknown; text?: unknown };
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
    else if (block.type === 'image') parts.push('[image]');
  }
  const text = parts.length > 0 ? parts.join('\n') : JSON.stringify(result ?? null);
  return cutAt(text, PREVIEW_CHARS);
}
