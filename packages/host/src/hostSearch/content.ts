// Content search: `rg` over a root, its hits streamed as they are found.

import type { HostSearchMatch } from '@patch/wire';
import { rgLines } from './rg.js';
import { unitArgs, type StagedPlan, type Where } from './units.js';

/** A search that found this many matches stops early and reports `truncated`. */
export const HOST_SEARCH_MAX_MATCHES = 500;

/** A search still going after this long stops with what it has and reports `truncated`: a rare word in a big home. */
export const CONTENT_TIMEOUT_MS = 30_000;

/** A preview line longer than this is cut — the results list is one line each. */
const MAX_PREVIEW_LEN = 300;

// `--null` ends the path with a NUL, so a path containing `:` parses.
const LINE = /^([^\0]+)\0(\d+):(\d+):(.*)$/s;

function parse(line: string): HostSearchMatch | null {
  const m = LINE.exec(line);
  if (!m) return null;
  const preview = m[4]!;
  return {
    path: m[1]!,
    line: Number(m[2]),
    column: Number(m[3]),
    preview: preview.length > MAX_PREVIEW_LEN ? `${preview.slice(0, MAX_PREVIEW_LEN)}…` : preview,
  };
}

/**
 * Searches the plan's units in order, passing hits on as they are found, until done or `signal`
 * stops it. Says whether anything went unsearched, for the limit on units or for time.
 */
export async function searchContent(
  plan: StagedPlan,
  query: string,
  caseSensitive: boolean,
  onBatch: (batch: HostSearchMatch[]) => void,
  signal: AbortSignal,
  where?: Where,
  timeoutMs = CONTENT_TIMEOUT_MS,
): Promise<boolean> {
  const deadline = AbortSignal.timeout(timeoutMs);
  const stop = AbortSignal.any([signal, deadline]);
  const common = ['--line-number', '--column', '--null', '--no-heading', '--color=never', '-F'];
  if (!caseSensitive) common.push('-i');
  let dropped = false;
  for (const stage of plan) {
    const { units, capped } = await stage;
    dropped ||= capped;
    for (const unit of units) {
      if (stop.aborted) return deadline.aborted;
      const code = await rgLines(
        [...common, ...unitArgs(unit, where), '--', query, '.'],
        unit.dir,
        (lines) => {
          const hits = lines.flatMap((l) => parse(l.startsWith('./') ? l.slice(2) : l) ?? []);
          if (unit.rel !== '') for (const h of hits) h.path = `${unit.rel}/${h.path}`;
          if (hits.length > 0) onBatch(hits);
        },
        stop,
      );
      // 0 is matches found, 1 none, 2 some directories unreadable (the rest still searched).
      if (code !== null && code > 2) throw new Error(`rg exited ${code}`);
    }
  }
  return dropped || deadline.aborted;
}
