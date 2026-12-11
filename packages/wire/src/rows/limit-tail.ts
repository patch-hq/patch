import type { Row } from './types.js';

/**
 * The keys of the trailing error lines a usage-limit card already says, which are not drawn beside it.
 * A turn's own failure is a row of its own and stays (Retry lives on it), and so does anything older
 * than the first line that is not an error.
 */
export function limitTailKeys(rows: readonly Row[]): Set<string> {
  const keys = new Set<string>();
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i]!;
    if (r.kind === 'entry' && r.entry.kind === 'error' && r.entry.turnFailure !== undefined)
      continue;
    if (r.kind !== 'entry' || r.entry.kind !== 'error') break;
    keys.add(r.key);
  }
  return keys;
}
