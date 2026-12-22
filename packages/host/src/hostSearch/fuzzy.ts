// Ranking for name search: a query matches a path when its characters appear in
// order; matches in the file's own name and at word starts rank highest.

const WORD_START = new Set(['/', '.', '_', '-', ' ']);
const NAME_BONUS = 1000;
const CONSECUTIVE = 12;
const AT_WORD_START = 16;

/** Where each char of `query` lands in `lower` from `from`, or null when they do not all appear in order. */
function subsequence(lower: string, query: string, from: number): number[] | null {
  const at: number[] = [];
  let pos = from;
  for (const ch of query) {
    pos = lower.indexOf(ch, pos);
    if (pos === -1) return null;
    at.push(pos++);
  }
  return at;
}

/** Higher is better; null is no match. `lower` is the path lower-cased, `query` already lower-cased. */
export function scorePath(lower: string, query: string): number | null {
  const nameStart = lower.lastIndexOf('/') + 1;
  const inName = subsequence(lower, query, nameStart);
  const at = inName ?? subsequence(lower, query, 0);
  if (at === null) return null;
  let score = inName === null ? 0 : NAME_BONUS;
  for (let i = 0; i < at.length; i++) {
    const p = at[i]!;
    if (i > 0 && p === at[i - 1]! + 1) score += CONSECUTIVE;
    if (p === 0 || WORD_START.has(lower[p - 1]!)) score += AT_WORD_START;
  }
  return score - lower.length * 0.5 - at[0]! * 0.25;
}

export interface Ranked {
  index: number;
  score: number;
}

/** The `limit` best paths for `query`, best first, and how many matched in all. */
export function rankPaths(
  lowerPaths: readonly string[],
  query: string,
  limit: number,
): { best: Ranked[]; matched: number } {
  const q = query.toLowerCase();
  const best: Ranked[] = [];
  let matched = 0;
  for (let index = 0; index < lowerPaths.length; index++) {
    const score = scorePath(lowerPaths[index]!, q);
    if (score === null) continue;
    matched++;
    if (best.length === limit && score <= best[limit - 1]!.score) continue;
    let lo = 0;
    let hi = best.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (best[mid]!.score >= score) lo = mid + 1;
      else hi = mid;
    }
    best.splice(lo, 0, { index, score });
    if (best.length > limit) best.pop();
  }
  return { best, matched };
}
