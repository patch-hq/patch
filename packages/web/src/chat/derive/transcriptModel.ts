import { entriesOf, pageAttempts, type Row, type RowsState } from '@patch/wire/rows';
import { liveAttemptSelection, type AttemptSelection } from '../../lib/turnAttempts.js';
import type { ChatEventEntry } from '../../stores/chatStore.js';
import { isRunning, type ChatRow } from '../../stores/types.js';

const isQueued = (r: Row): boolean => r.kind === 'entry' && r.entry.queued === true;

/**
 * What the transcript needs to know about its rows and the chat row, read once
 * per render. Pure: nothing here changes what the store or cache holds.
 */
export interface TranscriptModel {
  /** The rows of the log, then the sends waiting on it, paged to the attempts shown. */
  live: readonly Row[];
  /** Queued turns are held at the tail and render below the thinking indicator. */
  queued: readonly Row[];
  showThinking: boolean;
  /** A job chat's first user turn is the trigger the job sent, not something typed. */
  firstUserSeq: number | undefined;
  /** While the limit card is up, the trailing error/interruption lines saying the same are not drawn. */
  limitTail: ReadonlySet<string>;
  /** The newest user turn, when it failed and the chat is idle: the one failure that offers Continue and Retry. */
  failedTurnSeq: number | undefined;
  /** Only the newest end, and only while the chat is idle, can offer Continue. */
  continueTurnId: string | null;
  /** The attempt each re-sent turn's pager is parked on, by the turn's seq. */
  attemptSel: ReadonlyMap<number, number>;
  promoteHoverPos: number | null;
}

function failedTurn(timeline: readonly ChatEventEntry[]): number | undefined {
  for (let i = timeline.length - 1; i >= 0; i--) {
    const e = timeline[i]!;
    if (e.kind === 'message' && e.role === 'user') return e.turnFailure ? e.seq : undefined;
  }
  return undefined;
}

export function deriveTranscript(
  timeline: readonly ChatEventEntry[],
  row: ChatRow,
  built: readonly Row[],
  attemptSelRaw: ReadonlyMap<number, AttemptSelection>,
  promoteHover: string | null,
): TranscriptModel {
  // A page chosen before a newer attempt arrived is dropped, so the new run shows.
  const attemptSel = liveAttemptSelection(timeline, attemptSelRaw);
  const paged = pageAttempts(built, attemptSel);
  const live = paged.filter((r) => !isQueued(r));
  const queued = paged.filter(isQueued);
  // Read from the rows above the queued block, so a queued turn cannot mask a streaming reply.
  const last = live[live.length - 1];
  const lastIsStreaming =
    last?.kind === 'entry' &&
    last.entry.kind === 'message' &&
    last.entry.role === 'assistant' &&
    last.entry.streaming === true;

  const limitTail = new Set<string>();
  if (row.chatStatus?.limit) {
    for (let i = live.length - 1; i >= 0; i--) {
      const r = live[i]!;
      // The turn's own failure is a row of its own now; it is the one thing the
      // limit notice does not account for (Retry lives on it), so it stays drawn.
      if (r.kind === 'entry' && r.entry.kind === 'error' && r.entry.turnFailure !== undefined) {
        continue;
      }
      const quiet =
        r.kind === 'entry' &&
        (r.entry.kind === 'error' ||
          (r.entry.kind === 'message' && r.entry.role === 'system' && r.entry.synthetic));
      if (!quiet) break;
      limitTail.add(r.key);
    }
  }

  const lastEnd = row.chatStatus?.lastEnd;
  const queuedAt = queued.findIndex((r) => r.kind === 'entry' && r.entry.localId === promoteHover);
  return {
    live,
    queued,
    // A running chat must never look dead: the indicator stays through mid-turn gaps and hides only while a reply streams.
    showThinking: isRunning(row) && !lastIsStreaming,
    firstUserSeq: row.jobId
      ? timeline.find((e) => e.kind === 'message' && e.role === 'user')?.seq
      : undefined,
    limitTail,
    failedTurnSeq: isRunning(row) ? undefined : failedTurn(timeline),
    continueTurnId: lastEnd && !isRunning(row) ? lastEnd.turnId : null,
    attemptSel,
    // The queued message whose ↑ is hovered, as its 1-based place in the queued block.
    promoteHoverPos: promoteHover === null || queuedAt < 0 ? null : queuedAt + 1,
  };
}

/** The rows from the one holding timeline entry `start` on; the turns waiting on the server stay. */
export function rowsFrom(rows: readonly Row[], state: RowsState, start: number): readonly Row[] {
  const from = entriesOf(state)[start]?.rank;
  if (start <= 0 || from === undefined) return rows;
  let kept = true;
  return rows.filter((r) => {
    // A turn-end line follows the row before it.
    if (r.kind !== 'turnEnd') kept = r.rank >= from || r.rank < 0;
    return kept;
  });
}
