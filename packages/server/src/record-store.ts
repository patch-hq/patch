// The record of every chat, as the rest of the server sees it: one async interface over the database. Reads go
// to the readers and cost what the answer costs. A write resolves once it is committed and on the disk, so its
// acknowledgement can be trusted by a host that then trims its own copy.

import {
  branchChain,
  forkPointIndex,
  type BranchEntry,
  type ForkPoint,
  type StoppedBy,
  type TrackBranch,
  type TurnOutcome,
  type WireEvent,
} from '@patch/wire';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Logger } from 'pino';
import type { Database } from './db/database.js';
import { LiveTail, type TailEntry } from './live-tail.js';
import { RECORD_WRITE } from './record-apply.js';
import { RECORD_FORK, type ForkContext } from './record-fork.js';
import { RECORD_READ, type PageAsk, type TrackWhere } from './record-read.js';
import type { UserMessageRow } from './record-activity.js';
import { toRow, type Outcome, type Row } from './record-rows.js';

/** Which branch's track a history read is for (spec/04 § Branching). */
export interface TrackAsk {
  /** The chat's branch graph; empty for a chat that has only ever had one track. */
  branches: readonly TrackBranch[];
  branchId: string;
}

export interface Ack {
  chatId: string;
  /** The highest seq of this chat that is now durable. */
  throughSeq: number;
}

export interface AppendResult {
  /** One per event, in order. */
  outcomes: Outcome[];
  acks: Ack[];
}

export interface TurnEnd {
  turnId: string;
  cause: 'stopped' | 'interrupted';
  stoppedBy?: StoppedBy;
  seq: number;
}

export interface TurnRecord {
  turnId: string;
  started?: { seq: number };
  ended?: { seq: number; outcome?: string; error?: { message: string } };
}

export interface Page {
  entries: WireEvent[];
  more: boolean;
  through: number;
  turnEnds: TurnEnd[];
}

export interface Facts {
  /** The highest seq the server holds, or knows the host's log reaches; -1 when it holds none. */
  highWater: number;
  turnCount: number;
  /** The latest turn that started and has not ended. */
  openTurn: unknown;
}

type Message = Extract<WireEvent, { type: 'chat.message' }>;

export interface RecordedWork {
  /**
   * `after` is the last seq before the turn began. `outcome` is null until the turn's end is in the record, which
   * every message of the turn is ahead of.
   */
  turn: { id: string; after: number; outcome: TurnOutcome | null } | null;
  /** The seq of the last message the agent wrote. */
  said: number | null;
  through: number;
}

export interface RecordStoreOptions {
  db: Database;
  /** Where blob bodies are stored, by hash. */
  blobDir: string;
  logger: Pick<Logger, 'warn'>;
  tail?: LiveTail;
}

function trackOf(track: TrackAsk | undefined): TrackWhere | null {
  if (track === undefined || track.branches.length === 0) return null;
  const root = track.branches.find((b) => b.parentBranchId === null)?.branchId ?? null;
  const segs = branchChain(track.branches, track.branchId).map((s) => ({
    b: s.branchId,
    u: Number.isFinite(s.upperBound) ? s.upperBound : null,
  }));
  return { segs, root };
}

const changes = (outcome: Outcome): boolean => outcome === 'new' || outcome === 'updated';

export class RecordStore {
  private readonly db: Database;
  private readonly blobDir: string;
  private readonly logger: Pick<Logger, 'warn'>;
  readonly tail: LiveTail;
  private readonly committed = new Set<(chatIds: string[]) => void>();

  constructor(opts: RecordStoreOptions) {
    this.db = opts.db;
    this.blobDir = opts.blobDir;
    this.logger = opts.logger;
    this.tail = opts.tail ?? new LiveTail();
  }

  /** Told, after a write is on the disk, which chats it added to or changed. */
  onCommit(listener: (chatIds: string[]) => void): () => void {
    this.committed.add(listener);
    return () => this.committed.delete(listener);
  }

  private async read<T>(op: Parameters<Database['read']>[0], args: unknown): Promise<T> {
    return JSON.parse(await this.db.read(op as never, args as never)) as T;
  }

  /**
   * Takes events into the record. Resolves after the commit is durable; rejects, and keeps nothing, if it
   * could not be. The caller broadcasts only what came back `new` or `updated`.
   */
  async append(events: WireEvent[]): Promise<AppendResult> {
    const rows = events.map((e) =>
      toRow(e as unknown as Record<string, unknown>, (e as { chatId?: string }).chatId ?? ''),
    );
    const sent = rows.filter((r): r is Row => r !== null && r.chatId !== '');
    if (sent.length === 0) return { outcomes: rows.map(() => 'ignored'), acks: [] };
    const { outcomes: applied, before } = await this.db.write(RECORD_WRITE.apply, {
      rows: sent,
      blobDir: this.blobDir,
    });
    const outcomes: Outcome[] = [];
    const acks = new Map<string, number>();
    const fresh = new Map<string, TailEntry[]>();
    let next = 0;
    for (const row of rows) {
      const outcome = row === null || row.chatId === '' ? 'ignored' : applied[next++]!;
      outcomes.push(outcome);
      if (row === null || row.chatId === '') continue;
      if (outcome === 'conflict') {
        this.logger.warn(
          { chatId: row.chatId, seq: row.kind === 'event' ? row.seq : undefined },
          'a different event already holds this seq; not committed',
        );
      }
      this.noteLive(row, outcome, acks, fresh);
    }
    for (const [chatId, entries] of fresh) this.tail.record(chatId, before[chatId]!, entries);
    const changed = [
      ...new Set(rows.flatMap((r, i) => (r && changes(outcomes[i]!) ? [r.chatId] : []))),
    ];
    if (changed.length > 0) for (const listener of this.committed) listener(changed);
    return { outcomes, acks: [...acks].map(([chatId, throughSeq]) => ({ chatId, throughSeq })) };
  }

  private noteLive(
    row: Row,
    outcome: Outcome,
    acks: Map<string, number>,
    fresh: Map<string, TailEntry[]>,
  ): void {
    if (row.kind === 'answer') this.tail.answered(row.chatId, row.response.requestId);
    const seq = row.kind === 'event' ? row.seq : row.kind === 'turn' ? row.boundary.seq : -1;
    if (outcome !== 'conflict' && outcome !== 'ignored' && seq >= 0) {
      acks.set(row.chatId, Math.max(acks.get(row.chatId) ?? -1, seq));
    }
    if (row.kind === 'event' && (outcome === 'new' || outcome === 'updated')) {
      const entry = {
        ...JSON.parse(row.body),
        ...(row.ref ? { branchable: true } : {}),
      } as TailEntry;
      fresh.set(row.chatId, [...(fresh.get(row.chatId) ?? []), entry]);
    }
  }

  /** A person-readable page of the record (spec/03 § Chat history): after a seq, before one, or the last. */
  page(
    chatId: string,
    at: { after?: number; before?: number; limit: number; maxBytes?: number; track?: TrackAsk },
  ): Promise<Page> {
    const ask: PageAsk = { chatId, limit: at.limit, track: trackOf(at.track) };
    if (at.maxBytes !== undefined) ask.maxBytes = at.maxBytes;
    if (at.after !== undefined) ask.after = at.after;
    if (at.before !== undefined) ask.before = at.before;
    return this.read(RECORD_READ.page, ask);
  }

  /** The chat's last `limit` events of these types below seq `before`, oldest first. */
  latest(
    chatId: string,
    opts: { types: string[]; limit: number; before?: number },
  ): Promise<WireEvent[]> {
    return this.read(RECORD_READ.latest, { chatId, ...opts });
  }

  /** The last `limit` messages with text on the track, oldest first. */
  lastMessages(chatId: string, limit: number, track?: TrackAsk): Promise<Message[]> {
    const roles = ['user', 'assistant'];
    return this.read(RECORD_READ.lastMessages, { chatId, limit, roles, track: trackOf(track) });
  }

  /** The latest message the chat's agent wrote on the track. */
  async lastReply(chatId: string, track?: TrackAsk): Promise<Message | undefined> {
    const ask = { chatId, limit: 1, roles: ['assistant'], track: trackOf(track) };
    return (await this.read<Message[]>(RECORD_READ.lastMessages, ask))[0];
  }

  /** Where the chat's work stands in the record; `turnId` is the turn asked about, or else its branch's latest. */
  work(
    chatId: string,
    ask: { turnId?: string | undefined; branchId: string; track: TrackAsk },
  ): Promise<RecordedWork> {
    const { turnId, branchId, track } = ask;
    return this.read(RECORD_READ.work, {
      chatId,
      turnId: turnId ?? null,
      branchId,
      track: trackOf(track),
    });
  }

  /** The events above `seq`, from memory when the live tail covers it, so catching up costs nothing. */
  async since(
    chatId: string,
    seq: number,
    limit: number,
  ): Promise<{ entries: WireEvent[]; more: boolean }> {
    const held = this.tail.since(chatId, seq, limit);
    if (held) return held as unknown as { entries: WireEvent[]; more: boolean };
    return this.read(RECORD_READ.since, { chatId, after: seq, limit });
  }

  messageCount(chatId: string): Promise<number> {
    return this.read(RECORD_READ.messageCount, { chatId });
  }

  facts(chatId: string): Promise<Facts> {
    return this.read(RECORD_READ.facts, { chatId });
  }

  /** The seq a host taking the chat up gives its next entry. */
  async nextSeq(chatId: string): Promise<number> {
    return (await this.facts(chatId)).highWater + 1;
  }

  /** The chat's turns in the order they began, a page at a time; `next` is the cursor for the page after. */
  turns(chatId: string, at: { after?: string; limit: number }) {
    return this.read<{ turns: unknown[]; next: string | null }>(RECORD_READ.turns, {
      chatId,
      after: at.after ?? '',
      limit: at.limit,
    });
  }

  /** Every request on the chat still waiting for an answer: its questions, and the approvals live now. */
  async openRequests(chatId: string): Promise<WireEvent[]> {
    const questions = await this.read<WireEvent[]>(RECORD_READ.openQuestions, { chatId });
    return [...questions, ...this.tail.openRequests(chatId)];
  }

  /** A request the record keeps nothing of, held while it waits: an approval is live state, not history. */
  noteRequest(request: WireEvent & { chatId: string; requestId: string }): void {
    this.tail.asked(request);
  }

  /** The first turn that has not ended or ended at or after `seq`; null when there is none. */
  turnFrom(chatId: string, seq: number): Promise<TurnRecord | null> {
    return this.read(RECORD_READ.turnFrom, { chatId, seq });
  }

  /** The body a blob reference in the chat stands for, or null when the server holds none for it. */
  async readBlob(chatId: string, sha: string): Promise<Buffer | null> {
    if (!(await this.read<boolean>(RECORD_READ.holdsBlob, { chatId, sha }))) return null;
    try {
      return await readFile(join(this.blobDir, sha.slice(0, 2), sha.slice(2)));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  /** The provider's own id for the entry at `seq`, when the host sent one. */
  nativeRef(chatId: string, seq: number): Promise<unknown> {
    return this.read(RECORD_READ.nativeRef, { chatId, seq });
  }

  /** Every user message with `since <= createdAt <= until` in every chat, oldest first, a page at a time. */
  userMessages(range: {
    since: number;
    until: number;
    limit: number;
    after?: { ts: number; row: number };
  }) {
    return this.read<{ rows: UserMessageRow[]; next: { ts: number; row: number } | null }>(
      RECORD_READ.userMessages,
      { ...range, after: range.after ?? null },
    );
  }

  /**
   * Where a fork off `seq` on a track resumes the provider's session (spec/04 § Forking), from the record
   * alone: the same rule the surfaces offer the action by. Null when there is no such point and the request is
   * refused.
   */
  async forkPoint(
    chatId: string,
    track: TrackAsk | undefined,
    seq: number,
    kind: 'edit' | 'side',
    model: string | null | undefined,
  ): Promise<ForkPoint | null> {
    const c = await this.read<ForkContext>(RECORD_FORK.context, {
      chatId,
      seq,
      track: trackOf(track),
    });
    // A first turn stopped before anything was kept may be shown at seq 0 though the record has nothing yet:
    // it is the one turn that forks from an empty context.
    if (c.target === null) {
      return kind === 'edit' && seq === 0 && !c.anyEntry ? { throughNativeId: null } : null;
    }
    // The entries the rule reads, nearest last: any answer, the nearest entry with an id, the target.
    const entries: BranchEntry[] = [
      ...(c.hadOutput ? [{ type: 'chat.tool_call' }] : []),
      ...(c.nearest ? [{ type: 'chat.message', branchable: true }] : []),
      {
        type: c.target.type,
        ...(c.target.role !== undefined ? { role: c.target.role } : {}),
        ...(c.target.ref ? { branchable: true } : {}),
      },
    ];
    const at = forkPointIndex(kind, entries, entries.length - 1, model);
    if (at === null) return null;
    if (at === 'empty') return { throughNativeId: null };
    const ref = at === entries.length - 1 ? c.target.ref! : c.nearest!;
    return { throughNativeId: ref.id, fromSessionId: ref.sessionId };
  }

  /** The chat has no live surface or turn: its memory goes. Its record is untouched. */
  release(chatId: string): void {
    this.tail.release(chatId);
  }
}
