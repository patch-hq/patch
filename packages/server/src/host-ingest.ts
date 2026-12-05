// How a host's frames reach the server's record (spec/01 § Host outbox). The one
// place that decides whether a frame is recorded, and the ledger that lets the
// server take a resend of an outbox position once.
//
// The link acknowledges an outbox position only when this module says the frame
// is in the record (or was, and is the same), or was set aside whole in the
// dead-letter file. An acknowledgement covers every position below it, so one
// given for a frame that was neither kept nor set aside is a loss nobody sees.

import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  readdirSync,
  openSync,
  readFileSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import type { Logger } from 'pino';
import { isReservedSpecialThread, type WireEvent } from '@patch/wire';
import { entryBranch, type ChatLogStore } from './chat-log-store.js';
import type { ChatRegistry } from './chat-registry.js';
import { fsyncDir, fsyncDirAsync } from './host-inbox.js';
import { mkdir, open, rename } from 'node:fs/promises';

/**
 * What became of one host frame.
 * - `recorded`: kept in the record now.
 * - `duplicate`: the record already holds exactly this.
 * - `ignored`: not something the record keeps (live-only, or handled by another part of the server).
 * - `refused`: contradicts the record, or is not the sender's to write. Never acknowledged.
 */
export type IngestVerdict = 'recorded' | 'duplicate' | 'ignored' | 'refused';

export interface IngestResult {
  verdict: IngestVerdict;
  /** Whether surfaces are shown the event (live track, first time seen). */
  broadcast: boolean;
  /** Why it was refused. */
  reason?: string;
}

export interface HostIngestOptions {
  chatLogStore: ChatLogStore;
  chatRegistry: ChatRegistry;
  logger: Pick<Logger, 'info' | 'warn' | 'error'>;
  /** Where the outbox ledger lives. Absent keeps it in memory only (tests). */
  dataDir?: string;
  /** The host running the Manager: the only one whose special threads count. */
  managerHostId?: () => string | null;
}

interface LedgerEntry {
  epoch: string;
  through: number;
}

export class HostIngest {
  private readonly ledgerPath: string | null;
  private readonly ledger = new Map<string, LedgerEntry>();
  /** Positions handled by this process but not yet made durable, per host. */
  private readonly handled = new Map<string, Set<number>>();
  private ledgerDirty = false;
  /** What was said about each chat's refused entries, kept across a restart in the dead-letter files. */
  private readonly refused = new Map<string, string[]>();

  constructor(private readonly opts: HostIngestOptions) {
    this.ledgerPath = opts.dataDir ? join(opts.dataDir, 'host-outbox-ledger.json') : null;
    if (this.ledgerPath !== null && existsSync(this.ledgerPath)) {
      // The ledger is what stops a resent position being taken twice. Damaged,
      // it cannot be guessed at: refuse to start, as the record would.
      const parsed = JSON.parse(readFileSync(this.ledgerPath, 'utf8')) as Record<
        string,
        LedgerEntry
      >;
      for (const [hostId, entry] of Object.entries(parsed)) this.ledger.set(hostId, entry);
    }
    this.loadRefused();
  }

  /**
   * A host connected with this outbox epoch. A different epoch means its outbox
   * was recreated and numbers from 0 again, so what was acknowledged to the old
   * one says nothing about the new.
   */
  beginOutbox(hostId: string, epoch: string): void {
    const held = this.ledger.get(hostId);
    if (held && held.epoch === epoch) return;
    if (held) {
      this.opts.logger.warn(
        { hostId, was: held.epoch, now: epoch, through: held.through },
        'host ingest: the host has a new outbox; counting its positions from the start',
      );
    }
    this.ledger.set(hostId, { epoch, through: -1 });
    this.handled.delete(hostId);
    this.ledgerDirty = true;
  }

  /** Has this host's outbox position already been taken (resent after a drop or a restart)? */
  alreadyTaken(hostId: string, position: number): boolean {
    // Only a position that was itself handled counts: a later one never vouches for
    // an earlier one that was not.
    return (
      position <= (this.ledger.get(hostId)?.through ?? -1) ||
      (this.handled.get(hostId)?.has(position) ?? false)
    );
  }

  /** The frame at `position` was taken. Not acknowledged until `flush`. */
  taken(hostId: string, position: number): void {
    let set = this.handled.get(hostId);
    if (!set) this.handled.set(hostId, (set = new Set()));
    set.add(position);
  }

  /**
   * Make everything taken so far durable, then the ledger: once this resolves
   * the host may be told `through`. Rejects when the record cannot be made
   * durable; what was taken since the last flush is then forgotten, so the host's
   * resend is taken again rather than skipped. The syncs run off the event loop:
   * on a busy disk one can take seconds, and every chat waits while the loop does.
   */
  async flush(hostId: string, through: number): Promise<void> {
    try {
      await this.opts.chatLogStore.makeDurable();
      // What the chats' statuses were derived from what was just recorded goes to disk
      // with it: a host is told its turn boundary is kept only once the server would
      // still read that chat as running after a restart.
      this.opts.chatRegistry.flush();
      const entry = this.ledger.get(hostId);
      if (entry === undefined) throw new Error(`host ingest: no outbox begun for ${hostId}`);
      if (through > entry.through) {
        entry.through = through;
        this.ledgerDirty = true;
      }
      await this.saveLedger();
      const set = this.handled.get(hostId);
      if (set) for (const p of set) if (p <= entry.through) set.delete(p);
    } catch (err) {
      this.handled.delete(hostId);
      throw err;
    }
  }

  /**
   * Keep a frame the record would not take, whole, with why, in
   * `host-dead-letter/<host>.jsonl` (fsynced): nothing a host sent is discarded
   * without a trace. Throws when it cannot be kept.
   */
  deadLetter(
    hostId: string,
    position: number,
    frame: unknown,
    why: string,
    about?: { chatId: string; said: string },
  ): void {
    if (this.opts.dataDir === undefined) {
      this.opts.logger.error(
        { hostId, position, why },
        'host ingest: no data dir; dead letter only logged',
      );
      return;
    }
    const dir = join(this.opts.dataDir, 'host-dead-letter');
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `${encodeURIComponent(hostId)}.jsonl`);
    const fresh = !existsSync(path);
    const fd = openSync(path, 'a');
    try {
      writeSync(
        fd,
        `${JSON.stringify({ at: Date.now(), position, why, ...(about ?? {}), frame })}\n`,
      );
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (fresh) fsyncDir(dir);
    if (about) this.noteRefused(about.chatId, about.said);
  }

  /** What the server said when it set entries of this chat aside, newest last. */
  refusedNotes(chatId: string): readonly string[] {
    return this.refused.get(chatId) ?? [];
  }

  private noteRefused(chatId: string, said: string): void {
    const list = this.refused.get(chatId) ?? [];
    list.push(said);
    if (list.length > 5) list.shift();
    this.refused.set(chatId, list);
  }

  private loadRefused(): void {
    if (this.opts.dataDir === undefined) return;
    const dir = join(this.opts.dataDir, 'host-dead-letter');
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.jsonl')) continue;
      for (const line of readFileSync(join(dir, name), 'utf8').split('\n')) {
        if (line === '') continue;
        try {
          const rec = JSON.parse(line) as { chatId?: string; said?: string };
          if (rec.chatId && rec.said) this.noteRefused(rec.chatId, rec.said);
        } catch {
          // A torn last line: the append that tore it threw, and nothing was acknowledged.
        }
      }
    }
  }

  /** Is this the Manager's thread, said by a host that does not run them? */
  isForeignSpecialThread(event: WireEvent, fromHostId: string): boolean {
    const chatId = (event as { chatId?: unknown }).chatId;
    if (typeof chatId !== 'string' || !isReservedSpecialThread(chatId)) return false;
    const manager = this.opts.managerHostId?.() ?? null;
    return manager !== null && manager !== fromHostId;
  }

  /**
   * Take a host's event into the record, durably in the file (fsynced by
   * `flush` before any acknowledgement), and say what it was. The caller shows
   * surfaces the event only when `broadcast`.
   */
  record(event: WireEvent): IngestResult {
    const { chatLogStore, chatRegistry, logger } = this.opts;
    if (event.type === 'chat.turn_started' || event.type === 'chat.turn_ended') {
      // A turn boundary is a fact for the record and the chat's status, not
      // something a surface draws.
      chatLogStore.commit(event);
      return { verdict: 'recorded', broadcast: false };
    }
    const chatId = (event as { chatId?: unknown }).chatId;
    const row = typeof chatId === 'string' ? chatRegistry.get(chatId) : undefined;
    chatLogStore.notePermission(event, row?.activeBranchId ?? undefined);
    const outcome = chatLogStore.commit(event);
    if (outcome === 'duplicate') return { verdict: 'duplicate', broadcast: false };
    if (outcome === 'conflict') {
      const reason = `a host event (${event.type}) contradicts the committed log`;
      logger.error({ type: event.type, chatId }, `host ingest: ${reason}; refused`);
      return { verdict: 'refused', broadcast: false, reason };
    }
    // A side branch's entry is kept and not broadcast: no surface draws a second
    // track live (spec/04 § Parallel branches); history reads it.
    const live = row === undefined || !offTheLiveTrack(event, row);
    return { verdict: outcome === 'ignored' ? 'ignored' : 'recorded', broadcast: live };
  }

  /** The ledger write in progress, so two hosts' flushes write it one after the other. */
  private ledgerWrite: Promise<void> = Promise.resolve();

  private saveLedger(): Promise<void> {
    const next = this.ledgerWrite.then(() => this.writeLedger());
    this.ledgerWrite = next.catch(() => undefined);
    return next;
  }

  private async writeLedger(): Promise<void> {
    if (this.ledgerPath === null || !this.ledgerDirty) return;
    // Taken now: whatever changes from here is written by the next save.
    this.ledgerDirty = false;
    const text = JSON.stringify(Object.fromEntries(this.ledger));
    const dir = join(this.ledgerPath, '..');
    const tmp = `${this.ledgerPath}.tmp`;
    try {
      await mkdir(dir, { recursive: true });
      const fh = await open(tmp, 'w');
      try {
        await fh.writeFile(text);
        await fh.sync();
      } finally {
        await fh.close();
      }
      await rename(tmp, this.ledgerPath);
      await fsyncDirAsync(dir);
    } catch (err) {
      this.ledgerDirty = true;
      throw err;
    }
  }
}

/**
 * Whether a host's entry is on a track no surface draws live: a side branch, or
 * a branch the chat's graph does not name yet that is not its active one
 * (spec/04 § Parallel branches). Such an entry is kept in the record and read
 * through history; broadcasting it would interleave two conversations in the
 * one view a surface draws for the chat.
 */
function offTheLiveTrack(
  event: WireEvent,
  row: {
    branches: readonly { branchId: string; sideThread?: true }[];
    activeBranchId: string | null;
  },
): boolean {
  const branchId = entryBranch(event);
  if (branchId === undefined || branchId === row.activeBranchId) return false;
  const branch = row.branches.find((b) => b.branchId === branchId);
  if (branch !== undefined) return branch.sideThread === true;
  return row.activeBranchId !== null;
}
