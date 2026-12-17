import type { StoppedBy, TurnEndCause } from '../events.js';
import { turnEndLine } from '../turn-states.js';
import { isLogged, isTurnStart, type Entry, type HeldEntry, type LocalEntry } from './entry.js';
import type { ChatFacts, Row, TurnEnd, VoiceHandoffView } from './types.js';

/** How many localIds a chat remembers having settled, so a late `chat.queued` for one is ignored. */
export const KNOWN_LIMIT = 200;

/**
 * The lookups a fold needs, owned by the newest state alone and edited in place
 * as it moves on, so a commit costs what it touches rather than what is held.
 * An older state's `version` no longer matches, and applying it throws.
 */
export interface Held {
  version: number;
  byKey: Map<string, HeldEntry>;
  /** Every result seen, by call id, including ones whose call is not loaded. */
  results: Map<string, Entry>;
  handoffs: Map<number, VoiceHandoffView>;
  answers: Set<number>;
  /** localIds that have been queued, committed or cancelled. */
  known: Set<string>;
  /** `AskUserQuestion` permission cards, whose calls are not drawn again. */
  askCards: Entry[];
  /** Keys of the held errors, so clearing the transient ones does not look through the log. */
  errors: Set<string>;
  streaming: string | null;
  /** Key of the newest user turn: the one whose attempts the next reply belongs to. */
  openTurn: string | null;
}

export const emptyHeld = (): Held => ({
  version: 0,
  byKey: new Map(),
  results: new Map(),
  handoffs: new Map(),
  answers: new Set(),
  known: new Set(),
  askCards: [],
  errors: new Set(),
  streaming: null,
  openTurn: null,
});

/** One batch's working copy: entries are copied on first write, everything else is edited in place. */
export interface Work {
  held: Held;
  live: Entry[];
  liveOwned: boolean;
  /** Turns the server has accepted but not yet written to the log, in the order they came. */
  tail: LocalEntry[];
  rows: readonly Row<Entry>[];
  turnEnds: TurnEnd[];
  facts: ChatFacts;
  /** Ranks of the live entries added, changed or removed: where the rows must be drawn again. */
  dirty: number[];
  /** Entries whose row is the same but for what a fact says about it (hand-off state). */
  republished: string[];
  problems: string[];
}

/** Index of the first entry ranked after `rank`: where an entry of that rank goes. */
export function upperBound(live: readonly { rank: number }[], rank: number): number {
  let lo = 0;
  let hi = live.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (live[mid]!.rank <= rank) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function lowerBound(live: readonly { rank: number }[], rank: number): number {
  let lo = 0;
  let hi = live.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (live[mid]!.rank < rank) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function ownLive(w: Work): Entry[] {
  if (!w.liveOwned) {
    w.live = [...w.live];
    w.liveOwned = true;
  }
  return w.live;
}

/** Where `entry` sits in the live list, or -1 when it is not in it. */
export function indexOf(w: Work, entry: Entry): number {
  for (
    let i = lowerBound(w.live, entry.rank);
    i < w.live.length && w.live[i]!.rank === entry.rank;
    i++
  ) {
    if (w.live[i]!.key === entry.key) return i;
  }
  return -1;
}

/** The log's entry held under `key`; a send the log has not written is not one. */
export function get(w: Work, key: string): Entry | undefined {
  const held = w.held.byKey.get(key);
  return held && isLogged(held) ? held : undefined;
}

/** Every key names one entry; a second claim on it is a bug in whatever minted it. */
function claim(w: Work, entry: HeldEntry): void {
  if (w.held.byKey.has(entry.key)) w.problems.push(`duplicate key ${entry.key}`);
  w.held.byKey.set(entry.key, entry);
  if (entry.kind === 'error') w.held.errors.add(entry.key);
}

export function insert(w: Work, entry: Entry): void {
  claim(w, entry);
  const open = w.held.openTurn === null ? undefined : w.held.byKey.get(w.held.openTurn);
  if (isTurnStart(entry) && (!open || !isLogged(open) || entry.rank >= open.rank)) {
    w.held.openTurn = entry.key;
  }
  const live = ownLive(w);
  live.splice(upperBound(live, entry.rank), 0, entry);
  w.dirty.push(entry.rank);
}

/** Put the turns waiting on the server below the log. */
export function park(w: Work, entry: LocalEntry): void {
  claim(w, entry);
  w.tail = [...w.tail, entry];
}

/** `next` stands in for `entry`, in place. */
export function replace(w: Work, entry: Entry, next: Entry): void {
  w.held.byKey.set(entry.key, next);
  const at = indexOf(w, entry);
  if (at < 0) return void w.problems.push(`replaced an entry that is held nowhere: ${entry.key}`);
  ownLive(w)[at] = next;
  w.dirty.push(entry.rank);
}

/** `next` stands in for the unwritten turn `entry`, in place. */
export function replaceLocal(w: Work, entry: LocalEntry, next: LocalEntry): void {
  w.held.byKey.set(entry.key, next);
  const t = w.tail.indexOf(entry);
  if (t < 0) w.problems.push(`replaced an entry that is held nowhere: ${entry.key}`);
  else w.tail = w.tail.map((x, i) => (i === t ? next : x));
}

/** A turn the server has now written to the log: it leaves the tail for its place, keeping its key. */
export function promote(w: Work, entry: LocalEntry, next: Entry): void {
  w.tail = w.tail.filter((x) => x !== entry);
  w.held.byKey.delete(entry.key);
  insert(w, next);
}

export function remove(w: Work, entry: HeldEntry): void {
  w.held.byKey.delete(entry.key);
  w.held.errors.delete(entry.key);
  if (isLogged(entry)) {
    const at = indexOf(w, entry);
    if (at < 0) return;
    ownLive(w).splice(at, 1);
    w.dirty.push(entry.rank);
  } else w.tail = w.tail.filter((x) => x !== entry);
}

/** Remember a localId as settled, forgetting the oldest once the memory is full. */
export function know(w: Work, localId: string): void {
  const { known } = w.held;
  if (known.size >= KNOWN_LIMIT) known.delete(known.values().next().value!);
  known.add(localId);
}

/** A key not yet taken: the nth message at one seq (a resumed chat can replay a seq) is `.n`. */
export function mint(w: Work, base: string): string {
  let key = base;
  for (let n = 1; w.held.byKey.has(key); n++) key = `${base}.${n}`;
  return key;
}

/** The newest user turn started before the live entry at `from`. */
export function turnStartBefore(w: Work, from: number): Entry | undefined {
  for (let i = from - 1; i >= 0; i--) if (isTurnStart(w.live[i]!)) return w.live[i];
  return undefined;
}

/**
 * A rank just after everything held, for an entry the log gave no place: it sits
 * where it arrived, and never shares a rank with a neighbour.
 */
export function afterLast(w: Work): number {
  const last = w.live[w.live.length - 1]?.rank ?? -1;
  return Number.isInteger(last) ? last + 0.5 : last + (1 - (last % 1)) / 2;
}

/** Note how a turn ended, once per `turnId`, anchored to `anchor` or else the last settled entry. */
export function noteTurnEnd(
  w: Work,
  turnId: string,
  end: { cause: TurnEndCause; stoppedBy?: StoppedBy },
  anchor: string | null = w.live[w.live.length - 1]?.key ?? null,
): void {
  if (turnEndLine(end) === null || w.turnEnds.some((m) => m.turnId === turnId)) return;
  w.turnEnds = [
    ...w.turnEnds,
    {
      turnId,
      cause: end.cause,
      ...(end.stoppedBy !== undefined ? { stoppedBy: end.stoppedBy } : {}),
      anchor,
    },
  ];
}
