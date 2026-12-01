// The host outbox (spec/01 § Host outbox, spec/02 § Host outbox).
//
// Every transcript event the host sends the server is appended here first,
// under a position numbered across the whole host. The server acknowledges a
// position once it has recorded everything up to it; until then the event is
// kept on disk, so a dropped link, a half-open socket or a host restart costs
// nothing: after every reconnect the host resends what is past the last
// acknowledgement, and the server takes a resend of a position it holds once.
//
// An append is durable when `append` returns (the file and, for a new file, its
// directory are fsynced), and a write that fails throws: an event that is not on
// disk is not an event the host may carry on as if it had logged.
//
// One file, `<patchHome>/outbox.jsonl`: `{"epoch":"…"}` first, which names this
// outbox (positions only mean something within one epoch), then one
// `{"p":<position>,"e":<event>}` line per event and `{"ack":<position>}` lines
// as acknowledgements arrive. The file is rewritten with only what is still owed
// once enough of it is acknowledged.

import * as nodeFs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import type { Logger } from 'pino';
import type { WireEvent } from '@patch/wire';

/** Rewrite the file once this many acknowledged lines have built up. */
export const OUTBOX_COMPACT_AFTER = 2_000;

export interface OutboxEntry {
  position: number;
  event: WireEvent;
}

export interface OutboxOptions {
  path: string;
  logger: Pick<Logger, 'warn' | 'error'>;
  fs?: Pick<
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
  compactAfter?: number;
  /** Called after an acknowledgement drops entries. */
  onAck?: () => void;
}

export class Outbox {
  private readonly fs: NonNullable<OutboxOptions['fs']>;
  private readonly compactAfter: number;
  private readonly owed: OutboxEntry[] = [];
  private next = 0;
  private acked = -1;
  private epochId = '';
  /** Lines in the file that an acknowledgement has made dead weight. */
  private deadLines = 0;

  constructor(private readonly opts: OutboxOptions) {
    this.fs = opts.fs ?? nodeFs;
    this.compactAfter = opts.compactAfter ?? OUTBOX_COMPACT_AFTER;
    this.load();
    if (this.epochId === '') {
      this.epochId = randomUUID();
      this.write(`${JSON.stringify({ epoch: this.epochId })}\n`);
    }
  }

  /** Names this outbox file; the server counts positions per epoch. */
  epoch(): string {
    return this.epochId;
  }

  /** Keep `event` until the server acknowledges it; returns its position. Throws if it cannot be written. */
  append(event: WireEvent): number {
    const position = this.next;
    this.write(`${JSON.stringify({ p: position, e: event })}\n`);
    this.next += 1;
    this.owed.push({ position, event });
    return position;
  }

  /** The server has recorded every position up to `through`. */
  ack(through: number): void {
    if (through <= this.acked) return;
    this.acked = Math.min(through, this.next - 1);
    let dropped = 0;
    while (this.owed.length > 0 && this.owed[0]!.position <= this.acked) {
      this.owed.shift();
      dropped += 1;
    }
    this.deadLines += dropped + 1;
    if (this.deadLines >= this.compactAfter) this.compact();
    else this.write(`${JSON.stringify({ ack: this.acked })}\n`);
    if (dropped > 0) this.opts.onAck?.();
  }

  /** Everything not yet acknowledged, oldest first. */
  pending(): readonly OutboxEntry[] {
    return this.owed;
  }

  /** How far the server has acknowledged; -1 before the first acknowledgement. */
  acknowledged(): number {
    return this.acked;
  }

  private load(): void {
    const { path } = this.opts;
    if (!this.fs.existsSync(path)) return;
    const byPosition = new Map<number, WireEvent>();
    let lines = 0;
    for (const line of this.fs.readFileSync(path, 'utf8').split('\n')) {
      if (line === '') continue;
      lines += 1;
      let rec: { p?: unknown; e?: unknown; ack?: unknown; epoch?: unknown };
      try {
        rec = JSON.parse(line) as typeof rec;
      } catch {
        // A torn last line from a crash: the append that tore it threw, so the
        // event it held was never carried on as logged.
        this.opts.logger.warn({ path }, 'outbox: skipped an unreadable line');
        continue;
      }
      if (typeof rec.epoch === 'string') {
        this.epochId = rec.epoch;
      } else if (typeof rec.ack === 'number') {
        if (rec.ack > this.acked) this.acked = rec.ack;
      } else if (typeof rec.p === 'number' && rec.e && typeof rec.e === 'object') {
        byPosition.set(rec.p, rec.e as WireEvent);
        if (rec.p >= this.next) this.next = rec.p + 1;
      }
    }
    if (this.acked >= this.next) this.next = this.acked + 1;
    for (const [position, event] of [...byPosition].sort((a, b) => a[0] - b[0])) {
      if (position > this.acked) this.owed.push({ position, event });
    }
    this.deadLines = lines - this.owed.length;
  }

  private compact(): void {
    const { path } = this.opts;
    const body =
      JSON.stringify({ epoch: this.epochId }) +
      '\n' +
      JSON.stringify({ ack: this.acked }) +
      '\n' +
      this.owed.map((o) => JSON.stringify({ p: o.position, e: o.event }) + '\n').join('');
    const tmp = `${path}.tmp`;
    this.fs.writeFileSync(tmp, body);
    this.syncFile(tmp);
    this.fs.renameSync(tmp, path);
    this.syncDir(dirname(path));
    this.deadLines = 2;
  }

  /** Append one line durably. A failure throws; nothing is half-recorded in memory. */
  private write(line: string): void {
    const { path } = this.opts;
    this.fs.mkdirSync(dirname(path), { recursive: true });
    const fresh = !this.fs.existsSync(path);
    const fd = this.fs.openSync(path, 'a');
    try {
      this.fs.writeSync(fd, line);
      this.fs.fsyncSync(fd);
    } finally {
      this.fs.closeSync(fd);
    }
    if (fresh) this.syncDir(dirname(path));
  }

  private syncFile(path: string): void {
    const fd = this.fs.openSync(path, 'r');
    try {
      this.fs.fsyncSync(fd);
    } finally {
      this.fs.closeSync(fd);
    }
  }

  private syncDir(dir: string): void {
    this.syncFile(dir);
  }
}
