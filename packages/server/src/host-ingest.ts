// How a host's frames reach the server's record (spec/01 § Host outbox). The one
// place that decides whether a frame is recorded, and the ledger (the durable
// per-host high-water mark) that lets the server take a resend of an outbox
// position, of any type, once.
//
// The link acknowledges an outbox position only when this module says the frame
// is in the record (or was, and is the same), or was set aside whole in the
// dead-letter file. An acknowledgement covers every position below it, so one
// given for a frame that was neither kept nor set aside is a loss nobody sees.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from 'pino';
import { TURN_BOUNDARY_TYPES, type WireEvent } from '@patch/wire';
import type { ChatState } from './chat-state.js';
import { entryBranch } from './surface-entry.js';
import type { RecordStore } from './record-store.js';
import { QUESTION_TOOL, type Outcome } from './record-rows.js';
import type { RefusedEntry } from './issue-filer.js';
import { appendDurable, writeFileDurableAsync } from '@patch/wire/numbered-log';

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
  records: Pick<RecordStore, 'append' | 'noteRequest' | 'messageCount' | 'since'>;
  chatState: Pick<ChatState, 'open' | 'held' | 'setMessageCount'>;
  logger: Pick<Logger, 'info' | 'warn' | 'error'>;
  /** Where the outbox ledger lives. Absent keeps it in memory only (tests). */
  dataDir?: string;
}

const CONTRADICTS = 'a host entry contradicts the committed log';

type SeqEvent = WireEvent & { chatId: string; seq: number };

/** What an entry is, with nothing of what it says. */
function entryKind(event: WireEvent): string {
  return event.type === 'chat.message' ? `${event.type} (${event.role})` : event.type;
}

interface LedgerEntry {
  epoch: string;
  through: number;
}

export class HostIngest {
  private readonly ledgerPath: string | null;
  private readonly ledger = new Map<string, LedgerEntry>();
  /** The highest position this process has taken per host, before it is durable: a resend of it is not taken again. */
  private readonly takenThrough = new Map<string, number>();
  private ledgerDirty = false;
  private readonly waiting: Array<{
    event: WireEvent;
    resolve: (result: IngestResult) => void;
    reject: (err: unknown) => void;
  }> = [];
  /** The commit loop running now; it settles once everything recorded so far is on disk. */
  private commitRun: Promise<void> = Promise.resolve();
  private committing = false;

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
    this.takenThrough.delete(hostId);
    this.ledgerDirty = true;
  }

  /** Has this host's outbox position already been taken (resent after a drop or a restart)? */
  alreadyTaken(hostId: string, position: number): boolean {
    return (
      position <=
      Math.max(this.ledger.get(hostId)?.through ?? -1, this.takenThrough.get(hostId) ?? -1)
    );
  }

  /** The frame at `position` is in the record. Not acknowledged until `flush`. */
  taken(hostId: string, position: number): void {
    // A host's frames are taken in order, and none is skipped: one that is not kept stops the link.
    if (position > (this.takenThrough.get(hostId) ?? -1)) this.takenThrough.set(hostId, position);
  }

  /**
   * Write the ledger through `through`: once this resolves the host may be told. The record itself is
   * already durable, because a frame is `taken` only after its `record` resolved. Rejects when the ledger
   * cannot be written; what was taken since is then forgotten, so the host's resend is taken again.
   */
  async flush(hostId: string, through: number): Promise<void> {
    const entry = this.ledger.get(hostId);
    if (entry === undefined) throw new Error(`host ingest: no outbox begun for ${hostId}`);
    const was = entry.through;
    if (through > was) {
      entry.through = through;
      this.ledgerDirty = true;
    }
    try {
      await this.saveLedger();
    } catch (err) {
      entry.through = was;
      this.takenThrough.delete(hostId);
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
    appendDurable(
      join(this.opts.dataDir, 'host-dead-letter', `${encodeURIComponent(hostId)}.jsonl`),
      `${JSON.stringify({ at: Date.now(), position, why, ...(about ?? {}), frame })}\n`,
    );
  }

  /** Holds the frame's chat row, so what reads it while the frame is dealt with can answer without waiting. */
  async prepare(event: WireEvent): Promise<void> {
    const chatId = (event as { chatId?: unknown }).chatId;
    if (typeof chatId === 'string') await this.opts.chatState.open(chatId);
  }

  /**
   * Take a host's event into the record and say what it was. Events that arrive while a commit is on its way
   * join the next one, so a burst of frames costs one durable write. Resolves, in the order the events were
   * given, once the commit is on the disk; rejects, and keeps nothing, if it could not be. The caller shows
   * surfaces the event only when `broadcast`.
   */
  record(event: WireEvent): Promise<IngestResult> {
    // An approval is waited on, not kept: the record holds a question, and live state holds the rest.
    if (event.type === 'chat.permission_request' && event.request.tool !== QUESTION_TOOL) {
      this.opts.records.noteRequest(event);
    }
    return new Promise((resolve, reject) => {
      this.waiting.push({ event, resolve, reject });
      if (!this.committing) this.commitRun = this.commit();
    });
  }

  /** Resolves once every event recorded so far is on disk. */
  drained(): Promise<void> {
    return this.commitRun;
  }

  private async commit(): Promise<void> {
    this.committing = true;
    while (this.waiting.length > 0) {
      const batch = this.waiting.splice(0);
      try {
        const { outcomes } = await this.opts.records.append(batch.map((b) => b.event));
        await this.countMessages(batch, outcomes);
        for (const [i, b] of batch.entries()) {
          if (outcomes[i] === 'conflict') await this.logRefused(b.event as SeqEvent);
          b.resolve(this.result(b.event, outcomes[i]!));
        }
      } catch (err) {
        for (const b of batch) b.reject(err);
      }
    }
    this.committing = false;
  }

  private async countMessages(
    batch: Array<{ event: WireEvent }>,
    outcomes: Outcome[],
  ): Promise<void> {
    const grown = new Set(
      batch.flatMap(({ event }, i) =>
        event.type === 'chat.message' && (outcomes[i] === 'new' || outcomes[i] === 'updated')
          ? [event.chatId]
          : [],
      ),
    );
    for (const chatId of grown) {
      await this.opts.chatState.setMessageCount(
        chatId,
        await this.opts.records.messageCount(chatId),
      );
    }
  }

  private async logRefused(event: SeqEvent): Promise<void> {
    const { chatId, seq } = event;
    const [held] = (await this.opts.records.since(chatId, seq - 1, 1)).entries;
    const refusedEntry: RefusedEntry = {
      chatId,
      seq,
      sent: entryKind(event),
      held: entryKind(held!),
    };
    this.opts.logger.error({ refusedEntry }, `host ingest: ${CONTRADICTS}; refused`);
  }

  private held(event: WireEvent): ReturnType<ChatState['held']> {
    const chatId = (event as { chatId?: unknown }).chatId;
    return typeof chatId === 'string' ? this.opts.chatState.held(chatId) : undefined;
  }

  private result(event: WireEvent, outcome: Outcome): IngestResult {
    if (outcome === 'duplicate') return { verdict: 'duplicate', broadcast: false };
    if (outcome === 'conflict') {
      return { verdict: 'refused', broadcast: false, reason: CONTRADICTS };
    }
    // A turn boundary is a fact for the record and the chat's status, not something a surface draws.
    if (TURN_BOUNDARY_TYPES.has(event.type)) return { verdict: 'recorded', broadcast: false };
    // A side branch's entry is kept and not broadcast: no surface draws a second
    // track live (spec/04 § Parallel branches); history reads it.
    const row = this.held(event);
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
    try {
      await writeFileDurableAsync(this.ledgerPath, JSON.stringify(Object.fromEntries(this.ledger)));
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
    activeBranchId: string;
  },
): boolean {
  const branchId = entryBranch(event);
  if (branchId === undefined || branchId === row.activeBranchId) return false;
  const branch = row.branches.find((b) => b.branchId === branchId);
  return branch === undefined || branch.sideThread === true;
}
