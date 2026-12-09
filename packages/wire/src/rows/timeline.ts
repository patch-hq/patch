import { turnEndLine } from '../turn-states.js';
import { isTurnStart, type Entry } from './entry.js';
import { layout, type LayoutEnv } from './layout.js';
import { insertMarks, sameRow } from './marks.js';
import type { Row, SnoozeRow, TurnEnd, TurnEndRow, VoiceHandoffView } from './types.js';

const ASK_USER_QUESTION = 'AskUserQuestion';

/** An entry as a surface's store holds it today: the same facts, before it is given a place. */
export type FlatEntry = Omit<Entry, 'key' | 'rank' | 'attempt'> & { key?: string };

/** A held entry with the place `rowsFromTimeline` gives it. */
export type Placed<E extends FlatEntry> = E & Pick<Entry, 'key' | 'rank' | 'attempt'>;

/** How one turn ended, anchored to the entry it follows by seq (or localId, for a turn still being sent). */
export interface FlatTurnEnd extends Omit<TurnEnd, 'anchor'> {
  anchor: { seq: number; localId?: string } | null;
}

export interface TimelineContext {
  handoffs: Readonly<Record<number, VoiceHandoffView>>;
  snoozeRecords?: readonly SnoozeRow['record'][] | undefined;
  turnEnds: readonly FlatTurnEnd[];
}

/** What identifies an entry for as long as it exists: the sender's localId, else the log's own number. */
function keyOf(e: FlatEntry): string {
  if (e.key !== undefined) return e.key;
  switch (e.kind) {
    case 'tool_call':
      return `t${e.callId}`;
    case 'tool_result':
      return `r${e.callId ?? e.seq}`;
    case 'permission':
      return `p${e.requestId}`;
    case 'artifact':
      return `a${e.artifactId}`;
    case 'error':
      return `e${e.seq}:${e.errorCode}:${e.content}`;
    default:
      return `${e.role === 'system' ? 's' : 'm'}${e.seq}`;
  }
}

/** The attempt a reply at `seq` belongs to, when the turn it follows was re-sent. */
function attemptOf(anchor: FlatEntry | undefined, seq: number): number | undefined {
  const attempts = anchor?.attempts;
  if (!attempts || attempts.length < 2) return undefined;
  return attempts.reduce((owner, a, k) => (a.seq <= seq ? k : owner), 0);
}

const placed = new WeakMap<object, Placed<FlatEntry>>();

/** The same object for the same entry and attempt, so a row built from it can be recognised as unchanged. */
function place<E extends FlatEntry>(e: E, attempt: number | undefined): Placed<E> {
  const held = placed.get(e);
  if (held && held.attempt === attempt) return held as Placed<E>;
  const next = { ...e, key: keyOf(e), rank: e.seq, ...(attempt === undefined ? {} : { attempt }) };
  placed.set(e, next);
  return next;
}

/** The entries that draw rows, placed, and the results the calls among them came back with. */
function keyed<E extends FlatEntry>(
  timeline: readonly E[],
): { calls: Placed<E>[]; results: Map<string, Placed<E>> } {
  const calls: Placed<E>[] = [];
  const results = new Map<string, Placed<E>>();
  const called = new Set(timeline.flatMap((e) => (e.kind === 'tool_call' ? [e.callId] : [])));
  let anchor: E | undefined;
  for (const e of timeline) {
    if (e.kind === 'tool_result' && e.callId !== undefined && called.has(e.callId)) {
      if (!results.has(e.callId)) results.set(e.callId, place(e, undefined));
      continue;
    }
    if (isTurnStart(e)) anchor = e;
    calls.push(place(e, attemptOf(anchor, e.seq)));
  }
  return { calls, results };
}

/**
 * A surface's flat timeline laid out as rows, each keyed by a fact that does
 * not move, so an older page arriving above does not rename a row below it.
 * `previous` is what this chat drew last: a row that is unchanged keeps its
 * object, and a run that grew at either end keeps its key.
 */
export function rowsFromTimeline<E extends FlatEntry>(
  timeline: readonly E[],
  previous: readonly Row<Placed<E>>[],
  ctx: TimelineContext,
): Row<Placed<E>>[] {
  const { calls, results } = keyed(timeline);
  const answers = new Set(Object.values(ctx.handoffs).flatMap((h) => h.answerSeqs ?? []));
  const firstCard = calls.find(
    (e) => e.kind === 'permission' && e.tool === ASK_USER_QUESTION,
  )?.rank;
  const env: LayoutEnv<Placed<E>> = {
    results,
    handoffs: new Map(Object.entries(ctx.handoffs).map(([seq, h]) => [Number(seq), h])),
    answers,
    covered: (call) =>
      call.tool === ASK_USER_QUESTION && firstCard !== undefined && firstCard < call.rank,
  };
  const byKey = new Map(previous.map((r) => [r.key, r]));
  const rows = layout(calls, 0, calls.length, env, previous).map((row) => {
    const before = byKey.get(row.key);
    return before && sameRow(before as Row<Entry>, row as Row<Entry>) ? before : row;
  });
  const snoozes: SnoozeRow[] = (ctx.snoozeRecords ?? []).map((record) => ({
    kind: 'snooze',
    key: `snooze-${record.startedAt}`,
    rank: record.startSeq,
    record,
  }));
  const ends = ctx.turnEnds.flatMap((m) => {
    const text = turnEndLine(m);
    if (text === null) return [];
    const row: TurnEndRow = {
      kind: 'turnEnd',
      key: `turn-end-${m.turnId}`,
      rank: -1,
      turnId: m.turnId,
      cause: m.cause,
      ...(m.stoppedBy !== undefined ? { stoppedBy: m.stoppedBy } : {}),
      text,
    };
    const { anchor } = m;
    const held = anchor
      ? calls.find((e) =>
          anchor.localId !== undefined ? e.localId === anchor.localId : e.seq === anchor.seq,
        )
      : undefined;
    return [{ row, after: held?.rank }];
  });
  return insertMarks(rows, snoozes, ends);
}
