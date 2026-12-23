import type { ChatBranch, WireEvent } from '@patch/wire';
import { newRow } from './rows.js';
import type { ChatRow, PendingPermission, ProviderContextEntry } from './row.js';
import type { ChatEventEntry, RunningChat, ToolRunSummary } from './types.js';

/** Chat ids the reducer remembers across batches; each set is capped at `LEDGER_LIMIT`. */
export interface Ledger {
  /** Spawns the server refused: later events naming one are ignored. */
  retracted: ReadonlySet<string>;
  /** Chats confirmed by the REST roster or a live `chat.spawned`. */
  rostered: ReadonlySet<string>;
}

export const LEDGER_LIMIT = 200;
export const emptyLedger = (): Ledger => ({
  retracted: new Set(),
  rostered: new Set(),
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
  branchGraphs: Record<string, { activeBranchId: string; branches: ChatBranch[] }>;
  sideThreadPermissions: Record<string, PendingPermission[]>;
  toolRunSummaries: Record<string, Record<string, ToolRunSummary>>;
  running: Record<string, RunningChat>;
  providerContext: Record<string, Record<string, ProviderContextEntry>>;
  queueRefusal: QueueRefusal | null;
  ledger: Ledger;
}

/**
 * One batch's working copy. `chats` reads through to the held roster, and its own keys are the
 * rows this batch wrote: a commit costs the rows it names, not the account. `timelines` is a
 * shallow copy the reducers may write into; the other containers are replaced, never edited,
 * so an event that does not touch one leaves subscribers' reference unchanged.
 */
export interface Draft extends DraftState {
  /** URLs of artifacts republished in this batch; the store refreshes them after the commit. */
  republished: string[];
  ledgerOwned: Set<keyof Ledger>;
  /** Chats this batch took out of the roster. */
  removed: Set<string>;
  /** Per chat the transcript was cut back on, the highest seq dropped. */
  cuts: Map<string, number>;
}

export type Handler<T extends WireEvent['type']> = (
  d: Draft,
  e: Extract<WireEvent, { type: T }>,
) => void;
export type Handlers = { [T in WireEvent['type']]?: Handler<T> };

export function createDraft(state: DraftState): Draft {
  return {
    ...state,
    chats: Object.create(state.chats) as Record<string, ChatRow>,
    timelines: { ...state.timelines },
    republished: [],
    ledgerOwned: new Set(),
    removed: new Set(),
    cuts: new Map(),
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

/**
 * The chat's row, created only from a frame that names its host. A frame for a chat with no row and no host
 * (an older server's) leaves the row to the chat list; the transcript still folds.
 */
export function ensureRow(
  d: Draft,
  chatId: string,
  host?: { hostId?: string; folder?: string },
): ChatRow | undefined {
  const held = d.chats[chatId];
  if (held || host?.hostId === undefined) return held;
  return (d.chats[chatId] = newRow(chatId, host.hostId, host.folder ?? ''));
}

/** Advance the chat's seq cursor and fold `patch` into its row, if the chat has one. */
export function bump(d: Draft, chatId: string, seq: number, patch: Partial<ChatRow> = {}): void {
  const row = d.chats[chatId];
  if (row) d.chats[chatId] = { ...row, ...patch, lastSeq: Math.max(row.lastSeq, seq) };
}
