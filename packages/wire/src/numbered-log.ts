// The one durable log behind the host outbox and the server's host inbox
// (spec/01 § Host outbox, § Host inbox), and the fsync helpers every durable
// write in them shares. Node only.
//
// A log names itself with an epoch (positions only mean something within one),
// numbers what is appended, and keeps it on disk until the other side
// acknowledges the position. One file, append-only:
//   {"epoch":"…"}          first line
//   {"p":n, …fields}       an entry
//   {"ack":n}              everything up to n is acknowledged
// Rewritten with only what is still owed once enough of it is dead weight.

import * as nodeFs from 'node:fs';
import { mkdir, open, rename } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';

export type LogFs = Pick<
  typeof nodeFs,
  | 'existsSync'
  | 'readFileSync'
  | 'writeFileSync'
  | 'renameSync'
  | 'mkdirSync'
  | 'openSync'
  | 'writeSync'
  | 'fsyncSync'
  | 'closeSync'
>;

/** Make a file's content, or a directory's entries, durable. */
export function fsyncPath(path: string, fs: LogFs = nodeFs): void {
  const fd = fs.openSync(path, 'r');
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/** Replace a file whole: a temp file, fsynced, renamed over it, then the directory fsynced. */
export function writeFileDurable(path: string, text: string, fs: LogFs = nodeFs): void {
  fs.mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  fs.writeFileSync(tmp, text);
  fsyncPath(tmp, fs);
  fs.renameSync(tmp, path);
  fsyncPath(dirname(path), fs);
}

/** {@link writeFileDurable}, with the syncs off the event loop: on a busy disk one can take seconds. */
export async function writeFileDurableAsync(path: string, text: string): Promise<void> {
  const dir = dirname(path);
  await mkdir(dir, { recursive: true });
  const tmp = `${path}.tmp`;
  const syncAndClose = async (target: string, write?: string): Promise<void> => {
    const fh = await open(target, write === undefined ? 'r' : 'w');
    try {
      if (write !== undefined) await fh.writeFile(write);
      await fh.sync();
    } finally {
      await fh.close();
    }
  };
  await syncAndClose(tmp, text);
  await rename(tmp, path);
  await syncAndClose(dir);
}

/** Append one line and, unless `sync` is false, fsync it (and the directory, for a new file). Throws on failure. */
export function appendDurable(path: string, line: string, sync = true, fs: LogFs = nodeFs): void {
  fs.mkdirSync(dirname(path), { recursive: true });
  const fresh = !fs.existsSync(path);
  const fd = fs.openSync(path, 'a');
  try {
    fs.writeSync(fd, line);
    if (sync) fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  if (fresh) fsyncPath(dirname(path), fs);
}

export interface NumberedLogOptions<T extends { position: number }> {
  /** The file; null keeps the log in memory only (tests). */
  path: string | null;
  logger: { warn(obj: object, msg: string): void };
  /** The fields an entry adds to its `{"p":n}` line. */
  toLine: (item: T) => object;
  /** The entry a line holds, or null when it is not one. */
  fromLine: (rec: { p: number } & Record<string, unknown>) => T | null;
  fs?: LogFs;
  /** Rewrite the file once this many dead lines have built up. */
  compactAfter: number;
  /** Fsync acknowledgement lines too (a lost one only means a resend). Default true. */
  syncAck?: boolean;
}

export class NumberedLog<T extends { position: number }> {
  private readonly fs: LogFs;
  private readonly owed: T[] = [];
  private next = 0;
  private acked = -1;
  private epochId = '';
  /** Lines in the file that an acknowledgement has made dead weight. */
  private deadLines = 0;

  constructor(private readonly opts: NumberedLogOptions<T>) {
    this.fs = opts.fs ?? nodeFs;
    const lines = this.load();
    if (this.epochId !== '') return;
    // Lines but no epoch: damaged, and a wrong guess would renumber what is owed.
    if (lines > 0) throw new Error(`numbered log: ${opts.path} has no epoch line; it is damaged`);
    this.epochId = randomUUID();
    this.write(`${JSON.stringify({ epoch: this.epochId })}\n`, true);
  }

  /** Names this log; the other side counts positions per epoch. */
  epoch(): string {
    return this.epochId;
  }

  /** Keep the entry `make` builds under the next position until it is acknowledged. Throws if it cannot be written. */
  append(make: (position: number) => T): T {
    const item = make(this.next);
    this.write(`${JSON.stringify({ p: item.position, ...this.opts.toLine(item) })}\n`, true);
    this.next += 1;
    this.owed.push(item);
    return item;
  }

  /** Put `item` where the owed entry at its position was; the line it adds replaces the old one on reload. Throws if it cannot be written. */
  replace(item: T): void {
    const at = this.owed.findIndex((o) => o.position === item.position);
    if (at < 0) throw new Error(`numbered log: nothing owed at position ${item.position}`);
    this.write(`${JSON.stringify({ p: item.position, ...this.opts.toLine(item) })}\n`, true);
    this.owed[at] = item;
    this.deadLines += 1;
  }

  /** Everything up to `through` is acknowledged. Returns how many entries that dropped. */
  ack(through: number): number {
    if (through <= this.acked) return 0;
    this.acked = Math.min(through, this.next - 1);
    let dropped = 0;
    while (this.owed.length > 0 && this.owed[0]!.position <= this.acked) {
      this.owed.shift();
      dropped += 1;
    }
    this.deadLines += dropped + 1;
    if (this.deadLines >= this.opts.compactAfter) this.compact();
    else this.write(`${JSON.stringify({ ack: this.acked })}\n`, this.opts.syncAck ?? true);
    return dropped;
  }

  /** Everything not yet acknowledged, oldest first. */
  pending(): readonly T[] {
    return this.owed;
  }

  /** How far the other side has acknowledged; -1 before the first acknowledgement. */
  acknowledged(): number {
    return this.acked;
  }

  /** Returns how many lines the file held. */
  private load(): number {
    const { path, logger } = this.opts;
    if (path === null || !this.fs.existsSync(path)) return 0;
    const byPosition = new Map<number, T>();
    let lines = 0;
    for (const line of this.fs.readFileSync(path, 'utf8').split('\n')) {
      if (line === '') continue;
      lines += 1;
      let rec: { epoch?: unknown; ack?: unknown; p?: unknown } & Record<string, unknown>;
      try {
        rec = JSON.parse(line) as typeof rec;
      } catch {
        // A torn last line from a crash: the append that tore it threw, so what
        // it held was never carried on as logged.
        logger.warn({ path }, 'numbered log: skipped an unreadable line');
        continue;
      }
      if (typeof rec.epoch === 'string') this.epochId = rec.epoch;
      else if (typeof rec.ack === 'number') this.acked = Math.max(this.acked, rec.ack);
      else if (typeof rec.p === 'number') {
        const item = this.opts.fromLine(rec as { p: number } & Record<string, unknown>);
        if (!item) continue;
        // A later line for the same position replaces it.
        byPosition.set(rec.p, item);
        this.next = Math.max(this.next, rec.p + 1);
      }
    }
    if (this.acked >= this.next) this.next = this.acked + 1;
    this.owed.push(
      ...[...byPosition.values()]
        .filter((i) => i.position > this.acked)
        .sort((a, b) => a.position - b.position),
    );
    this.deadLines = lines - this.owed.length;
    return lines;
  }

  private compact(): void {
    const { path } = this.opts;
    if (path === null) return;
    writeFileDurable(
      path,
      JSON.stringify({ epoch: this.epochId }) +
        '\n' +
        JSON.stringify({ ack: this.acked }) +
        '\n' +
        this.owed
          .map((i) => JSON.stringify({ p: i.position, ...this.opts.toLine(i) }) + '\n')
          .join(''),
      this.fs,
    );
    this.deadLines = 2;
  }

  /** Append one line. A failure throws; nothing is half-recorded in memory. */
  private write(line: string, sync: boolean): void {
    if (this.opts.path !== null) appendDurable(this.opts.path, line, sync, this.fs);
  }
}
