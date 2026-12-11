import type { ChatSearchRange } from './events.js';

export interface HighlightSegment {
  text: string;
  marked: boolean;
}

/**
 * Split `text` into alternating plain / marked runs from `[start, end)` ranges.
 * The ranges come off the wire, so they are treated defensively: clamped to the
 * string, empty or inverted ones dropped, and overlapping or touching ones
 * merged — a result never draws a mark inside a mark, or throws.
 */
export function highlightSegments(
  text: string,
  ranges: readonly ChatSearchRange[] | readonly (readonly [number, number])[],
): HighlightSegment[] {
  const clamped = ranges
    .map(([s, e]): [number, number] => [
      Math.max(0, Math.min(text.length, Math.floor(s))),
      Math.max(0, Math.min(text.length, Math.floor(e))),
    ])
    .filter(([s, e]) => e > s)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: [number, number][] = [];
  for (const r of clamped) {
    const last = merged[merged.length - 1];
    if (last !== undefined && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  const out: HighlightSegment[] = [];
  let at = 0;
  for (const [s, e] of merged) {
    if (s > at) out.push({ text: text.slice(at, s), marked: false });
    out.push({ text: text.slice(s, e), marked: true });
    at = e;
  }
  if (at < text.length || out.length === 0) out.push({ text: text.slice(at), marked: false });
  return out;
}
