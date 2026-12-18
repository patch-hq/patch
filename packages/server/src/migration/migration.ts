// The one-off move from the old jsonl store into the database. The old store keeps serving while the files are
// imported and caught up; then writes pause, the last bytes and the roster go over, and if everything checks the
// caller switches stores in one step. Anything that does not check leaves the old store serving, and says so.

import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from 'pino';
import type { Database } from '../db/database.js';
import {
  IMPORT,
  IMPORT_PROGRESS,
  type FileState,
  type Imported,
  type VerifiedMark,
} from './ops.js';
import { IMPORT_VERIFY } from './read-ops.js';
import { importRoster, rosterProblems } from './roster-import.js';
import type { Summary } from './lines.js';

/** A catch-up pass that moves less than this is quiet enough to pause for: the pause's own pass is exact. */
const CONVERGED_BYTES = 1_000_000;
/**
 * Files are handed to the writer until this many bytes are waiting, and the writer commits what has queued
 * together. Many small chat files cost one commit between them, not one each; a large file is on its own.
 */
const WRITE_BATCH_BYTES = 16 * 1024 * 1024;
/** Enough files in flight to keep the readers busy while the marks for finished ones are written. */
const VERIFY_JOBS = 8;
const MARKS_PER_WRITE = 500;
/** Chats indexed in one transaction: measured on the live-sized data, the same time as one pass at a quarter of the memory. */
const INDEX_CHATS_PER_WRITE = 1500;
const FILES_PAGE = 1000;
const REPORTED_PROBLEMS = 20;

export interface CutoverHooks {
  /** Stops the old store taking writes, and writes its chat index to disk. */
  pause(): Promise<void>;
  /** The record is verified: switch to the database and let writes resume. */
  commit(): Promise<void>;
  /** The record is not verified: let writes resume on the old store. */
  abort(): Promise<void>;
}

export type Phase =
  | 'idle'
  | 'importing'
  | 'indexing'
  | 'verifying'
  | 'cutting-over'
  | 'done'
  | 'failed';

/** What Settings → Server shows as "Migrating records · N of M chats". */
export interface MigrationProgress {
  phase: Phase;
  chatsDone: number;
  chatsTotal: number;
  bytesDone: number;
  bytesTotal: number;
  /** Goes up with every unit of work finished, in any phase: a reader that sees it stand still sees a stall. */
  tick: number;
  problems: string[];
}

export interface MigrationOptions {
  db: Database;
  accountDir: string;
  logger: Pick<Logger, 'info' | 'warn' | 'error'>;
  hooks: CutoverHooks;
}

interface OldFile {
  name: string;
  chatId: string;
  size: number;
}

async function inParallel<T>(items: T[], jobs: number, work: (item: T) => Promise<void>) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await work(items[next++]!);
  };
  await Promise.all(Array.from({ length: Math.min(jobs, items.length) }, worker));
}

/** Runs `work` on each item with as many in flight as fit in `budget` by `weight`, and always at least one. */
async function withinBudget<T>(
  items: T[],
  budget: number,
  weight: (item: T) => number,
  work: (item: T) => Promise<void>,
) {
  let next = 0;
  let waiting = 0;
  let inFlight = 0;
  let wake: (() => void) | null = null;
  const running = new Set<Promise<void>>();
  while (next < items.length) {
    const item = items[next]!;
    const w = weight(item);
    if (inFlight > 0 && waiting + w > budget) {
      await new Promise<void>((resolve) => (wake = resolve));
      continue;
    }
    next++;
    waiting += w;
    inFlight++;
    const job = work(item).finally(() => {
      waiting -= w;
      inFlight--;
      running.delete(job);
      wake?.();
      wake = null;
    });
    running.add(job);
  }
  await Promise.all(running);
}

/** True once a migration has verified and switched; the new store is then the only one. */
export async function isCutOver(db: Database): Promise<boolean> {
  const value = await db.read(IMPORT_PROGRESS.state, { name: 'cutover' });
  return JSON.parse(value) !== null;
}

/** Logs how long each phase took since the last one, so a run on real data says where its time went. */
function phaseTimer(logger: Pick<Logger, 'info'>) {
  let last = Date.now();
  return {
    done(phase: string, extra: Record<string, unknown> = {}): void {
      const now = Date.now();
      logger.info({ phase, ms: now - last, ...extra }, 'migration: phase finished');
      last = now;
    },
  };
}

export class Migration {
  private readonly logDir: string;
  private readonly blobDir: string;
  private readonly offsets = new Map<string, number>();
  private readonly failed = new Map<string, string>();
  /** What each file held as it was imported, to verify against the database without reading the file again. */
  private readonly read = new Map<string, { offset: number; summary: Summary }>();
  private readonly state: MigrationProgress = {
    phase: 'idle',
    chatsDone: 0,
    chatsTotal: 0,
    bytesDone: 0,
    bytesTotal: 0,
    tick: 0,
    problems: [],
  };

  constructor(private readonly opts: MigrationOptions) {
    this.logDir = join(opts.accountDir, 'chat-logs');
    this.blobDir = join(this.logDir, 'blobs');
  }

  progress(): MigrationProgress {
    return { ...this.state, problems: [...this.state.problems] };
  }

  /** Resolves with the final progress: `done`, or `failed` with the problems found, which are also logged. */
  async run(): Promise<MigrationProgress> {
    const { db, hooks, logger } = this.opts;
    if (await isCutOver(db)) return this.finish('done');
    const timer = phaseTimer(logger);
    try {
      this.state.phase = 'importing';
      await this.loadOffsets();
      // Messages are indexed in one pass once the events are in, not event by event as they arrive.
      const indexed = JSON.parse(await db.read(IMPORT_PROGRESS.state, { name: 'messageIndex' }));
      if (indexed === null) await db.write(IMPORT.deferIndex, {});
      let passes = 0;
      do passes++;
      while ((await this.importPass()) >= CONVERGED_BYTES);
      timer.done('import', { passes });
      if (indexed !== 1) {
        this.state.phase = 'indexing';
        await this.buildIndex();
        timer.done('message index');
      }
      this.state.phase = 'verifying';
      const fileProblems = await this.verifyFiles(this.list());
      timer.done('verify');
      const integrity = JSON.parse(await db.read(IMPORT_VERIFY.integrity, {})) as string[];
      timer.done('integrity_check');
      const early = [...this.failures(), ...fileProblems, ...integrityProblems(integrity)];
      if (early.length > 0) return this.fail(early);
    } catch (error) {
      return this.crash(error);
    }

    this.state.phase = 'cutting-over';
    await hooks.pause();
    try {
      await this.importPass();
      timer.done('final catch-up');
      const roster = await importRoster(db, join(this.opts.accountDir, 'chat-index.jsonl'));
      const problems = [
        ...this.failures(),
        ...(await this.verifyFiles(this.list())),
        ...(await rosterProblems(db, roster.ids)),
      ];
      timer.done('final roster and verify');
      if (problems.length > 0) {
        await hooks.abort();
        return this.fail(problems);
      }
      logger.info(
        { facts: roster.facts },
        'migration: chat status facts are rebuilt as hosts attach',
      );
    } catch (error) {
      await hooks.abort();
      return this.crash(error);
    }
    await db.write(IMPORT.setState, { name: 'cutover', value: Date.now() });
    await hooks.commit();
    return this.finish('done');
  }

  private finish(phase: Phase): MigrationProgress {
    this.state.phase = phase;
    return this.progress();
  }

  private fail(problems: string[]): MigrationProgress {
    this.state.problems = problems;
    this.opts.logger.error(
      { count: problems.length, problems: problems.slice(0, REPORTED_PROBLEMS) },
      'migration: the new record did not verify; the old store keeps serving',
    );
    return this.finish('failed');
  }

  private crash(error: unknown): MigrationProgress {
    const message = error instanceof Error ? error.message : String(error);
    this.opts.logger.error({ err: error }, 'migration: stopped; the old store keeps serving');
    return this.fail([message]);
  }

  private failures(): string[] {
    return [...this.failed].map(([file, message]) => `${file}: ${message}`);
  }

  private async loadOffsets(): Promise<void> {
    for (let after = ''; ; ) {
      const page = JSON.parse(
        await this.opts.db.read(IMPORT_PROGRESS.files, { after, n: FILES_PAGE }),
      ) as Array<[string, number]>;
      for (const [file, offset] of page) this.offsets.set(file, offset);
      if (page.length < FILES_PAGE) return;
      after = page[page.length - 1]![0];
    }
  }

  /** The chat files as they are now, in a stable order. Empty files have no record. */
  private list(): OldFile[] {
    return existsSync(this.logDir)
      ? readdirSync(this.logDir)
          .filter((name) => name.endsWith('.jsonl'))
          .sort()
          .map((name) => ({
            name,
            chatId: name.slice(0, -'.jsonl'.length),
            size: this.sizeOf(name),
          }))
          .filter((file) => file.size > 0)
      : [];
  }

  private sizeOf(name: string): number {
    return statSync(join(this.logDir, name)).size;
  }

  /** Imports what has grown since each file's offset; returns the bytes moved. */
  private async importPass(): Promise<number> {
    const files = this.list();
    const todo = files.filter(
      (f) => f.size > (this.offsets.get(f.name) ?? 0) && !this.failed.has(f.name),
    );
    this.state.chatsTotal = files.length;
    this.state.chatsDone = files.length - todo.length;
    this.state.bytesTotal = files.reduce((sum, f) => sum + f.size, 0);
    this.state.bytesDone = files.reduce((sum, f) => sum + (this.offsets.get(f.name) ?? 0), 0);
    let moved = 0;
    await withinBudget(
      todo,
      WRITE_BATCH_BYTES,
      (f) => f.size - (this.offsets.get(f.name) ?? 0),
      async (file) => {
        try {
          const done = await this.importFile(file);
          moved += done.moved;
          this.state.bytesDone += done.moved;
        } catch (error) {
          this.failed.set(file.name, error instanceof Error ? error.message : String(error));
        }
        this.state.chatsDone++;
      },
    );
    return moved;
  }

  /** Indexes every message, a range of chats to a transaction, then puts the triggers back. */
  private async buildIndex(): Promise<void> {
    const { db } = this.opts;
    await db.write(IMPORT.clearIndex, {});
    this.state.chatsDone = 0;
    this.state.tick++;
    for (let after = ''; ; ) {
      const range = await db.write(IMPORT.buildIndex, { after, n: INDEX_CHATS_PER_WRITE });
      if (range.last === null) break;
      after = range.last;
      this.state.chatsDone += range.chats;
      this.state.tick++;
    }
    await db.write(IMPORT.finishIndex, {});
  }

  private async importFile(file: OldFile): Promise<Imported> {
    const done = (await this.opts.db.write(IMPORT.file, {
      file: file.name,
      path: join(this.logDir, file.name),
      chatId: file.chatId,
      upTo: file.size,
      blobDir: this.blobDir,
    })) as Imported;
    this.offsets.set(file.name, file.size - done.torn);
    if (done.summary)
      this.read.set(file.name, { offset: file.size - done.torn, summary: done.summary });
    else this.read.delete(file.name);
    if (done.replaced > 0)
      this.opts.logger.warn(
        { file: file.name, events: done.replaced },
        'migration: a later line replaced an event at its seq, as the old store does',
      );
    if (done.skipped > 0)
      this.opts.logger.warn(
        { file: file.name, lines: done.skipped },
        'migration: skipped lines that are not JSON, as the old store did',
      );
    return done;
  }

  /** Compares each file with the database, skipping files already verified up to their offset. */
  private async verifyFiles(files: OldFile[]): Promise<string[]> {
    const problems: string[] = [];
    let marks: VerifiedMark[] = [];
    this.state.chatsDone = 0;
    this.state.chatsTotal = files.length;
    const flush = async () => {
      const batch = marks;
      marks = [];
      if (batch.length > 0) await this.opts.db.write(IMPORT.verified, { marks: batch });
    };
    await inParallel(files, VERIFY_JOBS, async (file) => {
      const verdict = await this.verifyFile(file);
      this.state.chatsDone++;
      this.state.tick++;
      problems.push(...verdict.problems);
      if (verdict.mark) marks.push(verdict.mark);
      if (marks.length >= MARKS_PER_WRITE) await flush();
    });
    await flush();
    return problems;
  }

  private async verifyFile(file: OldFile): Promise<{ problems: string[]; mark?: VerifiedMark }> {
    const { db } = this.opts;
    if (this.failed.has(file.name)) return { problems: [] };
    const held = JSON.parse(
      await db.read(IMPORT_PROGRESS.fileState, { file: file.name }),
    ) as FileState;
    if (held.verifiedOffset === held.offset) return { problems: [] };
    // The file side is what the import read, when it read this file from its start up to this offset. A file
    // that grew since, or was imported in more than one run, is read again. The database side is always read
    // from the database, so a row that did not land, or landed changed, is found either way.
    const read = this.read.get(file.name);
    const [inFile, inDb] = (await Promise.all([
      read !== undefined && read.offset === held.offset
        ? JSON.stringify(read.summary)
        : db.read(IMPORT_VERIFY.scanFile, {
            path: join(this.logDir, file.name),
            chatId: file.chatId,
            upTo: held.offset,
          }),
      db.read(IMPORT_VERIFY.summary, { chatId: file.chatId }),
    ]).then((both) => both.map((json) => JSON.parse(json)))) as [Summary, Summary];
    if (inFile.count !== inDb.count || inFile.top !== inDb.top || inFile.hash !== inDb.hash) {
      return {
        problems: [
          `${file.chatId}: the file holds ${inFile.count} events up to seq ${inFile.top}, the database ${inDb.count} up to ${inDb.top}${inFile.hash === inDb.hash ? '' : ' (content differs)'}`,
        ],
      };
    }
    const sideHash = JSON.parse(await db.read(IMPORT_VERIFY.sideHash, { chatId: file.chatId }));
    return {
      problems: [],
      mark: {
        file: file.name,
        offset: held.offset,
        chatId: file.chatId,
        count: inDb.count,
        top: inDb.top,
        hash: inDb.hash,
        sideHash,
      },
    };
  }
}

function integrityProblems(answer: string[]): string[] {
  return answer.length === 1 && answer[0] === 'ok'
    ? []
    : answer.map((s) => `integrity_check: ${s}`);
}
