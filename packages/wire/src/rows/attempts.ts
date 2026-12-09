import { isTurnStart } from './entry.js';
import type { Row } from './types.js';

/**
 * The rows a pager shows (spec/14 § Attempt pager): a turn the host re-sent is
 * one bubble whose attempts are paged, so the replies of the attempts not shown
 * are left out. `selected` maps a turn's seq to the attempt its pager is on;
 * a turn with none selected shows its newest.
 */
export function pageAttempts(
  rows: readonly Row[],
  selected: ReadonlyMap<number, number>,
): readonly Row[] {
  let shown: number | undefined;
  const visible = rows.filter((row) => {
    if (row.kind === 'entry' && isTurnStart(row.entry)) {
      const attempts = row.entry.attempts;
      shown =
        attempts && attempts.length > 1
          ? Math.min(selected.get(row.entry.seq) ?? attempts.length - 1, attempts.length - 1)
          : undefined;
      return true;
    }
    return shown === undefined || row.attempt === undefined || row.attempt === shown;
  });
  return visible.length === rows.length ? rows : visible;
}
