/** One kind of live thing: the width of each of its item chips, and of the one chip that counts them. */
export interface FitGroup {
  kind: string;
  items: readonly number[];
  count: number;
}

export interface FitPlan {
  /** Kinds drawn as one count chip rather than a chip per item. */
  collapsed: ReadonlySet<string>;
  /** Groups drawn, from the first; the rest are folded into the "+N" chip. */
  shown: number;
}

const total = (widths: readonly number[], gap: number): number =>
  widths.reduce((sum, w) => sum + w, 0) + gap * Math.max(0, widths.length - 1);

/**
 * How to draw the groups in `available` width beside the `fixed` chips, keeping the most detail.
 * Kinds with the most items collapse to a count first, one at a time; if every kind is a count
 * and they still do not fit, trailing counts go into a "+N" chip of width `more`.
 */
export function planChips(
  available: number,
  gap: number,
  fixed: readonly number[],
  groups: readonly FitGroup[],
  more: number,
): FitPlan {
  const widthsOf = (collapsed: ReadonlySet<string>, shown: number): number[] => [
    ...fixed,
    ...groups.slice(0, shown).flatMap((g) => (collapsed.has(g.kind) ? [g.count] : g.items)),
    ...(shown < groups.length ? [more] : []),
  ];
  const fits = (collapsed: ReadonlySet<string>, shown: number): boolean =>
    total(widthsOf(collapsed, shown), gap) <= available;

  const collapsed = new Set<string>();
  if (fits(collapsed, groups.length)) return { collapsed, shown: groups.length };
  const bySize = groups.map((g) => g.kind).sort((a, b) => count(b) - count(a));
  function count(kind: string): number {
    return groups.find((g) => g.kind === kind)!.items.length;
  }
  for (const kind of bySize) {
    collapsed.add(kind);
    if (fits(collapsed, groups.length)) return { collapsed, shown: groups.length };
  }
  let shown = groups.length;
  while (shown > 0 && !fits(collapsed, shown)) shown--;
  return { collapsed, shown };
}
