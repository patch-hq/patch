import { isTurnStart } from './entry.js';
import type { Entry, HeldEntry } from './entry.js';
import type { Row } from './types.js';

/**
 * The rows a pager shows (spec/14 § Attempt pager): a turn the host re-sent is
 * one bubble whose attempts are paged, so the replies of the attempts not shown
 * are left out. `selected` maps a turn's seq to the attempt its pager is on;
 * a turn with none selected shows its newest.
 */
export function pageAttempts<E extends HeldEntry>(
  rows: readonly Row<E>[],
  selected: ReadonlyMap<number, number>,
): readonly Row<E>[] {
  let shown: number | undefined;
  const visible = rows.filter((row) => {
    if (row.kind === 'entry' && isTurnStart(row.entry)) {
      const attempts = row.entry.attempts;
      shown =
        attempts && attempts.length > 1 && row.entry.seq !== undefined
          ? Math.min(selected.get(row.entry.seq) ?? attempts.length - 1, attempts.length - 1)
          : undefined;
      return true;
    }
    return shown === undefined || row.attempt === undefined || row.attempt === shown;
  });
  return visible.length === rows.length ? rows : visible;
}

/** Where a turn's pager was parked, and which run was the newest when it was. */
export interface AttemptSelection {
  idx: number;
  /** `seq` of the turn's last attempt at the moment the user paged. */
  lastSeq: number;
}

/**
 * The selections still worth honouring, as anchor seq → attempt index.
 *
 * A pager parked on an earlier attempt must not outlive the run it was parked
 * beside: when the newest attempt changes (the retry's echo replaces the
 * pending placeholder, or another retry begins) the user is waiting on that
 * new run, and keeping the old page would hide it — it would just disappear.
 */
export function liveAttemptSelection(
  timeline: readonly { seq: number; attempts?: readonly { seq: number }[] | undefined }[],
  selected: ReadonlyMap<number, AttemptSelection>,
): Map<number, number> {
  const live = new Map<number, number>();
  if (selected.size === 0) return live;
  for (const e of timeline) {
    const sel = selected.get(e.seq);
    const attempts = e.attempts;
    if (sel === undefined || attempts === undefined || attempts.length === 0) continue;
    if (attempts[attempts.length - 1]!.seq === sel.lastSeq) live.set(e.seq, sel.idx);
  }
  return live;
}

/** What a turn's pager shows: the attempt it is on, how many there are, and the newest one's seq (the key a selection goes stale by). */
export interface AttemptPager {
  index: number;
  count: number;
  lastSeq: number;
}

/** The pager of a turn that has earlier attempts worth paging to, parked on `at` (the newest when absent); null when there is none. */
export function attemptPager(
  entry: Pick<Entry, 'attempts' | 'pageable'>,
  at: number | undefined,
): AttemptPager | null {
  const attempts = entry.attempts;
  if (!entry.pageable || attempts === undefined || attempts.length === 0) return null;
  const last = attempts.length - 1;
  return {
    index: Math.min(at ?? last, last),
    count: attempts.length,
    lastSeq: attempts[last]!.seq,
  };
}
