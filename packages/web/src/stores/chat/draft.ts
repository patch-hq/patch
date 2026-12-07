import {
  turnEndLine,
  type ChatBranch,
  type StoppedBy,
  type TurnEndCause,
  type WireEvent,
} from '@patch/wire';
import { emptyRow } from './rows.js';
import type { ChatRow, PendingPermission } from '../types.js';
import type {
  ChatEventEntry,
  DelegateUpdateInfo,
  ToolRunSummary,
  TurnEndMark,
  VoiceHandoffView,
} from './types.js';

/** Chat ids the reducer remembers across batches; each set is capped at `LEDGER_LIMIT`. */
export interface Ledger {
  /** Spawns the server refused: later events naming one are ignored. */
  retracted: ReadonlySet<string>;
  /** Chats confirmed by the REST roster or a live `chat.spawned`. */
  rostered: ReadonlySet<string>;
  /** `${chatId}::${localId}` of turns whose persisted echo landed, so a late `chat.queued` is ignored. */
  settled: ReadonlySet<string>;
}

export const LEDGER_LIMIT = 200;
export const emptyLedger = (): Ledger => ({
  retracted: new Set(),
  rostered: new Set(),
  settled: new Set(),
});

/** The latest queue control the server refused; `nonce` makes a repeat a new event. */
export interface QueueRefusal {
  chatId: string;
  localId: string;
  action: 'unqueue' | 'promote' | 'edit';
  reason: 'delivered' | 'unknown';
  nonce: number;
}

/** The slice of store state a batch of events reads and may replace. */
export interface DraftState {
  hydrated: boolean;
  chats: Record<string, ChatRow>;
  timelines: Record<string, ChatEventEntry[]>;
  turnEnds: Record<string, TurnEndMark[]>;
  branchGraphs: Record<string, { activeBranchId: string; branches: ChatBranch[] }>;
  sideThreadPermissions: Record<string, PendingPermission[]>;
  toolRunSummaries: Record<string, Record<string, ToolRunSummary>>;
  voiceHandoffs: Record<string, Record<number, VoiceHandoffView>>;
  delegateUpdates: Record<string, Record<string, DelegateUpdateInfo>>;
  queueRefusal: QueueRefusal | null;
  ledger: Ledger;
}

/**
 * One batch's working copy. `chats` and `timelines` are shallow copies the
 * reducers may write into; the other containers are replaced, never edited, so
 * an event that does not touch one leaves subscribers' reference unchanged.
 */
export interface Draft extends DraftState {
  now: number;
  /** URLs of artifacts republished in this batch; the store refreshes them after the commit. */
  republished: string[];
  copied: Set<string>;
  ledgerOwned: Set<keyof Ledger>;
}

export type Handler<T extends WireEvent['type']> = (
  d: Draft,
  e: Extract<WireEvent, { type: T }>,
) => void;
export type Handlers = { [T in WireEvent['type']]?: Handler<T> };

export function createDraft(state: DraftState, now: number): Draft {
  return {
    ...state,
    chats: { ...state.chats },
    timelines: { ...state.timelines },
    now,
    republished: [],
    copied: new Set(),
    ledgerOwned: new Set(),
  };
}

/** Add to a ledger set, copying it once per batch and evicting the oldest entry when full. */
export function ledgerAdd(d: Draft, key: keyof Ledger, id: string): void {
  if (!d.ledgerOwned.has(key)) {
    d.ledger = { ...d.ledger, [key]: new Set(d.ledger[key]) };
    d.ledgerOwned.add(key);
  }
  const set = d.ledger[key] as Set<string>;
  if (set.size >= LEDGER_LIMIT) {
    const oldest = set.values().next();
    if (!oldest.done) set.delete(oldest.value);
  }
  set.add(id);
}

export function ensureRow(d: Draft, chatId: string, folder = ''): ChatRow {
  return (d.chats[chatId] ??= emptyRow(chatId, folder));
}

/** Advance the chat's seq cursor and fold `patch` into its row. */
export function bump(d: Draft, chatId: string, seq: number, patch: Partial<ChatRow> = {}): ChatRow {
  const row = ensureRow(d, chatId);
  return (d.chats[chatId] = { ...row, ...patch, lastSeq: Math.max(row.lastSeq, seq) });
}

/** This batch's private, mutable copy of a chat's timeline (copied once, so a long replay stays linear). */
export function ownTimeline(d: Draft, chatId: string): ChatEventEntry[] {
  if (!d.copied.has(chatId)) {
    d.timelines[chatId] = [...(d.timelines[chatId] ?? [])];
    d.copied.add(chatId);
  }
  return d.timelines[chatId]!;
}

/**
 * An entry's place is its seq: it goes ahead of the first committed entry with a
 * later seq, otherwise at the end, ahead of trailing queued (type-ahead) messages.
 */
export function insertLive(list: ChatEventEntry[], entry: ChatEventEntry): void {
  let at = list.length;
  while (at > 0 && list[at - 1]?.queued) at--;
  if (entry.seq >= 0) {
    const later = list.findIndex(
      (e) => e.seq > entry.seq && e.localId === undefined && e.streaming !== true,
    );
    if (later >= 0) at = later;
  }
  list.splice(at, 0, entry);
}

/**
 * Advance the cursor and add `entry` unless the timeline already holds an entry
 * of its kind with the same values for `keys` (a replay re-delivers events).
 * Returns whether it was added.
 */
export function appendOnce(
  d: Draft,
  chatId: string,
  entry: ChatEventEntry,
  ...keys: Array<keyof ChatEventEntry>
): boolean {
  bump(d, chatId, entry.seq);
  const by = keys.length > 0 ? keys : (['seq'] as const);
  if (d.timelines[chatId]?.some((e) => e.kind === entry.kind && by.every((k) => e[k] === entry[k])))
    return false;
  insertLive(ownTimeline(d, chatId), entry);
  return true;
}

export function lastIndexWhere<T>(list: readonly T[], pred: (item: T) => boolean): number {
  for (let i = list.length - 1; i >= 0; i--) if (pred(list[i]!)) return i;
  return -1;
}

/** Note how a turn ended, once per `turnId`, anchored to the last settled entry. */
export function addTurnEnd(
  d: Draft,
  chatId: string,
  turnId: string,
  end: { cause: TurnEndCause; stoppedBy?: StoppedBy },
): void {
  if (turnEndLine(end) === null || d.turnEnds[chatId]?.some((m) => m.turnId === turnId)) return;
  const tl = d.timelines[chatId] ?? [];
  const last = tl[lastIndexWhere(tl, (e) => !e.queued)];
  const mark: TurnEndMark = {
    turnId,
    cause: end.cause,
    ...(end.stoppedBy !== undefined ? { stoppedBy: end.stoppedBy } : {}),
    anchor: last
      ? { seq: last.seq, ...(last.localId !== undefined ? { localId: last.localId } : {}) }
      : null,
  };
  d.turnEnds = { ...d.turnEnds, [chatId]: [...(d.turnEnds[chatId] ?? []), mark] };
}
