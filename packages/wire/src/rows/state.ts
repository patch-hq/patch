import { snoozeDividerText } from '../snooze-format.js';
import { turnEndLine } from '../turn-states.js';
import type { StoppedBy, TurnEndCause, WireEvent } from '../events.js';
import { isLogged, type Entry, type LocalEntry } from './entry.js';
import { blockBounds, layout, type LayoutEnv } from './layout.js';
import { fold, markBranchable } from './fold.js';
import { insertMarks, sameRow } from './marks.js';
import type { ChatFacts, Row, RowKey, SnoozeRow, TurnEnd, TurnEndRow } from './types.js';
import {
  emptyHeld,
  get,
  lowerBound,
  noteTurnEnd,
  park,
  remove,
  replace,
  replaceLocal,
  upperBound,
  type Held,
  type Work,
} from './work.js';

const ASK_USER_QUESTION = 'AskUserQuestion';

/**
 * Everything the transcript of one chat is built from. Immutable to its
 * readers; `applyEvents` returns the next one and ends this one, whose lookups
 * the next takes over.
 */
export interface RowsState {
  /** The log's entries, in rank order. */
  readonly live: readonly Entry[];
  /** Turns the server has accepted but not yet written to the log, in the order they came. */
  readonly tail: readonly LocalEntry[];
  /** The rows the live entries make, in rank order, without dividers. */
  readonly rows: readonly Row<Entry>[];
  readonly turnEnds: readonly TurnEnd[];
  readonly facts: ChatFacts;
  /** The snooze dividers and turn-end lines, in the order they were told. */
  readonly marks: readonly (SnoozeRow | TurnEndRow)[];
  readonly held: Held;
  readonly version: number;
}

export interface Applied {
  state: RowsState;
  /** Keys of the rows that were added, redrawn or removed. */
  changed: RowKey[];
  /** URLs of artifacts republished in this batch. */
  republished: string[];
  /** Invariants the batch broke. A duplicate row key is a bug in whatever minted it. */
  problems: string[];
}

export function emptyRows(): RowsState {
  return {
    live: [],
    tail: [],
    rows: [],
    turnEnds: [],
    facts: { lastUpdated: 0 },
    marks: [],
    held: emptyHeld(),
    version: 0,
  };
}

export function envOf(held: Held): LayoutEnv {
  return {
    results: held.results,
    handoffs: held.handoffs,
    answers: held.answers,
    covered: (call) => {
      if (call.tool !== ASK_USER_QUESTION) return false;
      let card: Entry | undefined;
      for (const c of held.askCards)
        if (c.rank < call.rank && (!card || c.rank > card.rank)) card = c;
      // An unanswered or refused card cannot say why: the result the call came back with can.
      return (
        card !== undefined &&
        !(
          held.results.has(call.callId!) &&
          held.byKey.get(card.key)?.permissionResolved !== 'approve'
        )
      );
    },
  };
}

/** An entry range to draw again, and the ranks of every change in it (a removed entry has no index). */
interface Span {
  from: number;
  to: number;
  lo: number;
  hi: number;
}

/** The entry ranges to draw again, each widened to whole blocks and merged where they meet. */
function dirtyRanges(live: readonly Entry[], dirty: readonly number[]): Span[] {
  const merged: Span[] = [];
  for (const rank of [...new Set(dirty)].sort((a, b) => a - b)) {
    const at = lowerBound(live, rank);
    const span = {
      ...blockBounds(live, at, Math.max(at, upperBound(live, rank) - 1)),
      lo: rank,
      hi: rank,
    };
    const last = merged[merged.length - 1];
    if (last && span.from <= last.to + 1) {
      last.to = Math.max(last.to, span.to);
      last.hi = Math.max(last.hi, rank);
    } else merged.push(span);
  }
  return merged;
}

/** The rows after redrawing what changed; unchanged rows keep their object. */
function redraw(w: Work, changed: Set<RowKey>): readonly Row<Entry>[] {
  if (w.dirty.length === 0) return w.rows;
  if (w.live.length === 0) {
    for (const r of w.rows) changed.add(r.key);
    return [];
  }
  const rows = [...w.rows];
  const env = envOf(w.held);
  const ranges = dirtyRanges(w.live, w.dirty);
  for (let i = ranges.length - 1; i >= 0; i--) {
    const { from, to, lo, hi } = ranges[i]!;
    const start = lowerBound(rows, Math.min(lo, w.live[from]!.rank));
    const end = upperBound(rows, Math.max(hi, w.live[to]!.rank));
    const before = rows.slice(start, end);
    const fresh = layout(w.live, from, to + 1, env, before).map(
      (row) => before.find((p) => sameRow(p, row)) ?? row,
    );
    const kept = new Set(fresh.filter((r) => before.includes(r)));
    for (const r of before) if (!kept.has(r)) changed.add(r.key);
    for (const r of fresh) if (!kept.has(r)) changed.add(r.key);
    rows.splice(start, end - start, ...fresh);
  }
  return rows;
}

function marksOf(
  turnEnds: readonly TurnEnd[],
  snoozes: ChatFacts['snoozeRecords'],
  prior: RowsState['marks'],
): RowsState['marks'] {
  const reuse = <T extends SnoozeRow | TurnEndRow>(row: T): T =>
    (prior.find(
      (p) => p.kind === row.kind && p.key === row.key && JSON.stringify(p) === JSON.stringify(row),
    ) as T | undefined) ?? row;
  return [
    ...(snoozes ?? []).flatMap((record) =>
      (['start', 'return'] as const).flatMap((part) => {
        const text = snoozeDividerText(record, part);
        return text === null
          ? []
          : [
              reuse<SnoozeRow>({
                kind: 'snooze',
                key: `snooze-${part}-${record.startedAt}`,
                rank: part === 'start' ? record.startSeq : record.endSeq!,
                record,
                part,
                text,
              }),
            ];
      }),
    ),
    ...turnEnds.flatMap((m) => {
      const text = turnEndLine(m);
      return text === null ? [] : [reuse<TurnEndRow>(turnEndRow(m, text))];
    }),
  ];
}

/**
 * One batch against a state: `run` edits the working copy, then only the rows it
 * touched are drawn again. Every operation below is a batch.
 */
function step(state: RowsState, facts: ChatFacts, run: (w: Work) => void): Applied {
  if (state.held.version !== state.version)
    throw new Error('RowsState was already applied: use the one it returned');
  const w: Work = {
    held: state.held,
    live: state.live as Entry[],
    liveOwned: false,
    tail: state.tail as LocalEntry[],
    rows: state.rows,
    turnEnds: state.turnEnds as TurnEnd[],
    facts,
    dirty: [],
    republished: [],
    problems: [],
  };
  const tail = w.tail;
  const turnEnds = w.turnEnds;
  const results = w.held.results.size;
  run(w);
  const changed = new Set<RowKey>();
  const rows = redraw(w, changed);
  const marksStale = w.turnEnds !== turnEnds || facts.snoozeRecords !== state.facts.snoozeRecords;
  if (
    rows === state.rows &&
    w.tail === tail &&
    !marksStale &&
    w.facts === facts &&
    w.held.results.size === results
  ) {
    return { state, changed: [], republished: [], problems: w.problems };
  }
  const version = state.version + 1;
  w.held.version = version;
  const marks = marksStale ? marksOf(w.turnEnds, w.facts.snoozeRecords, state.marks) : state.marks;
  for (const m of marks) if (!state.marks.includes(m)) changed.add(m.key);
  return {
    state: {
      live: w.live,
      tail: w.tail,
      rows,
      turnEnds: w.turnEnds,
      facts: w.facts,
      marks,
      held: w.held,
      version,
    },
    changed: [...changed],
    republished: w.republished,
    problems: w.problems,
  };
}

/**
 * Apply events to a chat's transcript. Pure: the same state, events and facts
 * always give the same rows, and nothing reads a clock. Append, prepend and
 * filling a gap all come through here, and only the rows they touch are redrawn.
 */
export function applyEvents(
  state: RowsState,
  events: readonly WireEvent[],
  facts: ChatFacts,
): Applied {
  return step(state, facts, (w) => {
    for (const event of events) {
      fold(w, event);
      markBranchable(w, event);
    }
  });
}

/** A turn this surface sent and the server has not yet written to the log, shown below it. */
export function parkLocal(state: RowsState, entry: LocalEntry): RowsState {
  return step(state, state.facts, (w) => park(w, entry)).state;
}

/** Change, or with `null` remove, the log's entry named `key`; a key that is gone is left alone. */
export function editEntry(
  state: RowsState,
  key: string,
  edit: (entry: Entry) => Entry | null,
): RowsState {
  return step(state, state.facts, (w) => {
    const held = get(w, key);
    if (!held) return;
    const next = edit(held);
    if (next === null) remove(w, held);
    else replace(w, held, next);
  }).state;
}

/** Change, or with `null` remove, the unwritten turn named `key`; a key that is gone is left alone. */
export function editLocal(
  state: RowsState,
  key: string,
  edit: (entry: LocalEntry) => LocalEntry | null,
): RowsState {
  return step(state, state.facts, (w) => {
    const held = w.tail.find((x) => x.key === key);
    if (!held) return;
    const next = edit(held);
    if (next === null) remove(w, held);
    else replaceLocal(w, held, next);
  }).state;
}

/** Turn ends a history page states, each drawn after the entry at its `seq`; ones already held are kept. */
export function noteTurnEnds(
  state: RowsState,
  ends: readonly { turnId: string; cause: TurnEndCause; stoppedBy?: StoppedBy; seq: number }[],
): RowsState {
  return step(state, state.facts, (w) => {
    for (const { seq, ...end } of ends) {
      const at = w.live[lowerBound(w.live, seq)];
      noteTurnEnd(w, end.turnId, end, at?.rank === seq ? at.key : null);
    }
  }).state;
}

const rowsCache = new WeakMap<RowsState, readonly Row[]>();

function turnEndRow(m: Omit<TurnEnd, 'anchor'>, text: string): TurnEndRow {
  return {
    kind: 'turnEnd',
    key: `turn-end-${m.turnId}`,
    rank: -1,
    turnId: m.turnId,
    cause: m.cause,
    ...(m.stoppedBy !== undefined ? { stoppedBy: m.stoppedBy } : {}),
    text,
  };
}

/**
 * The chronological rows with dividers and turn-end lines in place, then the
 * turns still waiting on the server. Rows that did not change keep their object.
 * `lastEnd` is the end the chat's status states: one the log has not told of is
 * drawn at the close of the transcript.
 */
export function rowsOf(state: RowsState, lastEnd?: Omit<TurnEnd, 'anchor'>): readonly Row[] {
  let out = rowsCache.get(state);
  if (!out) {
    const ends = state.marks.flatMap((m) => {
      if (m.kind !== 'turnEnd') return [];
      const anchor = state.turnEnds.find((t) => t.turnId === m.turnId)!.anchor;
      const held = anchor === null ? undefined : state.held.byKey.get(anchor);
      return [{ row: m, after: held && isLogged(held) ? held.rank : undefined }];
    });
    const snoozes = state.marks.filter((m): m is SnoozeRow => m.kind === 'snooze');
    out = [
      ...insertMarks(state.rows, snoozes, ends),
      ...state.tail.map((e): Row => ({ kind: 'entry', key: e.key, rank: Infinity, entry: e })),
    ];
    rowsCache.set(state, out);
  }
  const text =
    lastEnd && !state.turnEnds.some((t) => t.turnId === lastEnd.turnId)
      ? turnEndLine(lastEnd)
      : null;
  return lastEnd && text !== null ? [...out, turnEndRow(lastEnd, text)] : out;
}

/**
 * The transcript cut back to its newest `maxRows` rows: older rows leave, whole,
 * and a question still waiting on an answer stays. `droppedBelow` is the
 * highest seq that left, or -1.
 */
export function cutToWindow(
  state: RowsState,
  maxRows: number,
): { state: RowsState; droppedBelow: number } {
  if (state.rows.length <= maxRows) return { state, droppedBelow: -1 };
  const edge = state.rows[state.rows.length - maxRows]!.rank;
  const pinned = (e: Entry): boolean =>
    e.kind === 'permission' && e.permissionResolved === undefined;
  const dropped = state.live.filter((e) => e.rank < edge && !pinned(e));
  const gone = new Set(dropped);
  const { held } = state;
  for (const e of dropped) {
    held.byKey.delete(e.key);
    held.errors.delete(e.key);
    if (e.callId) held.results.delete(e.callId);
  }
  const live = state.live.filter((e) => !gone.has(e));
  const rows = state.rows.filter(
    (r) => r.rank >= edge || (r.kind === 'entry' && !gone.has(r.entry)),
  );
  const turnEnds = state.turnEnds.filter((t) => t.anchor === null || held.byKey.has(t.anchor));
  const version = state.version + 1;
  held.version = version;
  const marks = marksOf(turnEnds, state.facts.snoozeRecords, state.marks);
  return {
    state: { ...state, live, rows, turnEnds, marks, version },
    droppedBelow: dropped.reduce((top, e) => Math.max(top, e.seq), -1),
  };
}
