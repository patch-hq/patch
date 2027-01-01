// The chat's own list of what it has accepted for the agent, in `<chatDir>/session.json`.
//
// A message is written here before it is acknowledged, so a restart finds out
// what the agent owes by reading this file and nothing else. States only move
// forward; an event seen twice (a reattached host replays the agent's output)
// is a no-op the second time.

import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileAtomicSync } from '../atomicWrite.js';
import {
  CONTINUE_TEXT,
  type AttachmentRef,
  type ChatSender,
  type JobSource,
  type PanelSource,
} from '@patch/wire';
import type { SessionMessage } from '../providers/session.js';
import type { PatchStart } from '@patch/wire/rows';
import { isRestrictedSource } from '../chat/restriction.js';

export type EntryState = 'accepted' | 'handed' | 'started' | 'completed' | 'cancelled';

const RANK: Record<EntryState, number> = {
  accepted: 0,
  handed: 1,
  started: 2,
  completed: 3,
  cancelled: 3,
};

/** What the chat needs to run a message as a turn of its own: who sent it and what it answers. Opaque to the provider. */
export interface TurnMeta {
  origin?: 'machine';
  jobTrigger?: boolean;
  job?: JobSource;
  /** A restricted chat or turn sent or scheduled it. */
  restricted?: true;
  from?: ChatSender;
  panel?: PanelSource;
  hookTrigger?: { hooks: Array<{ hookId: string; hookName: string }> };
  goalTrigger?: { kind?: string; reason: string };
  started?: PatchStart;
  /** The bubble in the record this message folds back onto. */
  retryOfSeq?: number;
  /** The message is already in the record at this seq: it is delivered, not drawn again. */
  drawnSeq?: number;
  fork?: { throughNativeId: string | null; fromSessionId?: string };
  /** Runs before the messages accepted while it waited (a released park). */
  ahead?: boolean;
  /** What the person sent, before the host built the prompt around it: what an edit of a waiting message is built from again. */
  asked?: { message: string; attachments?: AttachmentRef[]; voicePrefix?: string };
  /** Said in front of the message when the agent is already working as it is handed over, so it can tell who sent it. */
  whileWorking?: string;
  /** Said in front of a message the person did not write when the agent is idle as it is handed over: where it came from. */
  whenIdle?: string;
  /** Said after the message, however it is handed over: what a job's webhook request carried. */
  after?: string;
}

export interface LedgerEntry extends SessionMessage {
  state: EntryState;
  acceptedAt: number;
  turn: TurnMeta;
  /** The provider's output showed it took the message, so its saved session holds the turn (`sessionHolds`). */
  took?: true;
  /** What it was called on its earlier goes: the provider's session may still hold those copies. */
  pastUuids?: string[];
}

/**
 * A turn outside content started, or one a restricted chat or turn sent or scheduled: it runs
 * restricted, and never shares a turn with another.
 */
export function isRestrictedEntry(entry: LedgerEntry): boolean {
  return entry.turn.restricted === true || isRestrictedSource(entry.turn.job);
}

/**
 * Whether a branch's latest prompted turn was a restricted one. What follows it, a turn the agent
 * opens by itself or a process it left running, is restricted until the next one begins.
 */
function latestTurnRestricted(entries: readonly LedgerEntry[]): boolean {
  // The ledger is in the order its turns run. One only waiting has not begun, and one withdrawn
  // unrestricted may never have, so neither lifts anything.
  const last = [...entries]
    .reverse()
    .find(
      (e) =>
        e.state !== 'accepted' &&
        (isRestrictedEntry(e) ||
          e.took === true ||
          e.state === 'started' ||
          e.state === 'completed'),
    );
  return last !== undefined && isRestrictedEntry(last);
}

/** `latestTurnRestricted` of the ledger a branch left on disk; one never written has had no turn. */
export function ledgerLeftRestricted(path: string): boolean {
  return existsSync(path) && latestTurnRestricted(readEntries(path));
}

/** How many finished entries are kept for dedupe; older ones are still in the chat's log. */
export const KEPT_FINISHED = 100;

/** A name no two chats' messages can clash over, stable across hosts. */
const UUID_NAMESPACE = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';

/** RFC 4122 version 5: what a message is called on its first go, the same whichever host sends it. */
export function messageUuid(localId: string): string {
  const hash = createHash('sha1')
    .update(Buffer.from(UUID_NAMESPACE.replaceAll('-', ''), 'hex'))
    .update(localId)
    .digest();
  hash[6] = ((hash[6] ?? 0) & 0x0f) | 0x50;
  hash[8] = ((hash[8] ?? 0) & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Where a branch's ledger lives: the chat's root branch keeps `session.json`; every other branch's is beside it. */
export function ledgerPath(chatDir: string, branchId: string, rootBranchId: string): string {
  return join(chatDir, branchId === rootBranchId ? 'session.json' : `session.${branchId}.json`);
}

/** Whether any of the chat's ledgers holds a message its agent has not finished with. */
export function anyLedgerOwes(chatDir: string): boolean {
  if (!existsSync(chatDir)) return false;
  return readdirSync(chatDir)
    .filter((f) => /^session(\..+)?\.json$/.test(f))
    .some((f) => readEntries(join(chatDir, f)).some((e) => RANK[e.state] < RANK.completed));
}

interface LedgerFile {
  branchId: string;
  entries: LedgerEntry[];
}

/** A provider skips a message whose uuid its session already holds, so one that was begun goes again under a new one. */
function owedAgain(entry: LedgerEntry): void {
  if (RANK[entry.state] >= RANK.started) {
    entry.pastUuids = [...(entry.pastUuids ?? []), entry.uuid];
    entry.uuid = randomUUID();
  }
  entry.state = 'accepted';
}

const readFile = (path: string): LedgerFile => JSON.parse(readFileSync(path, 'utf8')) as LedgerFile;
const readEntries = (path: string): LedgerEntry[] => readFile(path).entries;

export class Ledger {
  private entries: LedgerEntry[];

  constructor(
    private readonly path: string,
    private readonly branchId: string,
    private readonly now: () => number,
  ) {
    this.entries = existsSync(path) ? readEntries(path) : [];
  }

  has(localId: string): boolean {
    return this.entries.some((e) => e.localId === localId);
  }

  /** Write the message down. A localId already held is a redelivery and changes nothing. */
  accept(message: SessionMessage, turn: TurnMeta = {}): 'new' | 'duplicate' {
    if (this.has(message.localId)) return 'duplicate';
    const entry: LedgerEntry = { ...message, turn, state: 'accepted', acceptedAt: this.now() };
    const first = turn.ahead ? this.entries.findIndex((e) => e.state === 'accepted') : -1;
    if (first >= 0) this.entries.splice(first, 0, entry);
    else this.entries.push(entry);
    this.save();
    return 'new';
  }

  /** Move an entry forward. Returns it when it moved, undefined when it was already that far or unknown. */
  advance(uuid: string, to: EntryState): LedgerEntry | undefined {
    const entry = this.entries.find((e) => e.uuid === uuid);
    if (entry === undefined || RANK[to] <= RANK[entry.state]) return undefined;
    entry.state = to;
    if (RANK[to] === RANK.completed) this.prune();
    this.save();
    return entry;
  }

  /** The agent began these and has since said something: its saved session holds them. */
  markTook(): void {
    let changed = false;
    for (const e of this.entries) {
      if (e.state === 'started' && e.took !== true) {
        e.took = true;
        changed = true;
      }
    }
    if (changed) this.save();
  }

  /** The newest turn that ended failed or withdrawn goes back to be carried on, ahead of what waits. */
  revive(): LedgerEntry | undefined {
    const entry = [...this.entries].reverse().find((e) => e.state === 'cancelled');
    if (entry === undefined) return undefined;
    this.entries = this.entries.filter((e) => e !== entry);
    const first = this.entries.findIndex((e) => RANK[e.state] < RANK.completed);
    owedAgain(entry);
    this.entries.splice(first < 0 ? this.entries.length : first, 0, entry);
    this.save();
    return entry;
  }

  /** The provider's session no longer holds these: they go as they were written. */
  forgetTook(entries: readonly LedgerEntry[]): void {
    for (const e of entries) delete e.took;
    if (entries.length > 0) this.save();
  }

  /** The turn's message was drawn in the record at `seq`: a later delivery of it does not draw it again. */
  noteDrawn(uuid: string, seq: number): void {
    const entry = this.entries.find((e) => e.uuid === uuid);
    if (entry === undefined || entry.turn.drawnSeq !== undefined) return;
    entry.turn = { ...entry.turn, drawnSeq: seq };
    this.save();
  }

  /** A turn that was refused or cut off goes back to wait for its next go, ahead of what was accepted behind it. */
  retry(entries: readonly LedgerEntry[]): void {
    const back = entries.filter((e) => RANK[e.state] < RANK.completed);
    if (back.length === 0) return;
    this.entries = this.entries.filter((e) => !back.includes(e));
    const first = this.entries.findIndex((e) => RANK[e.state] < RANK.completed);
    back.forEach(owedAgain);
    this.entries.splice(first < 0 ? this.entries.length : first, 0, ...back);
    this.save();
  }

  /** Change what a message not yet begun says, and what it was sent as. This can restrict it and never frees it. */
  rewrite(uuid: string, content: string, asked?: TurnMeta['asked'], restricted?: boolean): void {
    const entry = this.entries.find((e) => e.uuid === uuid);
    if (entry === undefined || RANK[entry.state] >= RANK.started) return;
    entry.content = content;
    if (asked !== undefined) entry.turn = { ...entry.turn, asked };
    if (restricted) entry.turn = { ...entry.turn, restricted: true };
    this.save();
  }

  /** The agent is gone: what it had been handed but not started goes back to be written to the next one. */
  requeueHanded(handed: LedgerEntry[] = this.in('handed')): void {
    for (const e of handed) e.state = 'accepted';
    if (handed.length > 0) this.save();
  }

  /**
   * The process that had begun these is gone, and the provider's session holds what it was given. They are over as
   * far as that process goes; one message asks the agent to carry on, ahead of whatever is waiting, as the same
   * kind of turn. The original is never sent again.
   */
  continueTaken(taken: LedgerEntry[]): void {
    const [first] = taken;
    if (first === undefined) return;
    for (const e of taken) this.advance(e.uuid, 'completed');
    const {
      fork: _fork,
      retryOfSeq: _retry,
      drawnSeq: _drawn,
      asked: _asked,
      whileWorking: _w,
      after: _a,
      ...kept
    } = first.turn;
    this.accept(
      {
        localId: `continue:${first.localId}`,
        uuid: messageUuid(`continue:${first.localId}`),
        mode: 'normal',
        content: CONTINUE_TEXT,
      },
      { ...kept, origin: 'machine', ahead: true },
    );
  }

  in(...states: EntryState[]): LedgerEntry[] {
    return this.entries.filter((e) => states.includes(e.state));
  }

  get latestTurnRestricted(): boolean {
    return latestTurnRestricted(this.entries);
  }

  /** Nothing is on its way to the agent that it has not yet begun. */
  get unsettled(): boolean {
    return this.entries.some((e) => e.state === 'handed');
  }

  private prune(): void {
    const finished = this.entries.filter((e) => RANK[e.state] === RANK.completed);
    const drop = new Set(finished.slice(0, Math.max(0, finished.length - KEPT_FINISHED)));
    if (drop.size > 0) this.entries = this.entries.filter((e) => !drop.has(e));
    for (const e of finished) {
      delete e.images;
    }
  }

  private save(): void {
    writeFileAtomicSync(
      this.path,
      `${JSON.stringify({ branchId: this.branchId, entries: this.entries })}\n`,
    );
  }
}
