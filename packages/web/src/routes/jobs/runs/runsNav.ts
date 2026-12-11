// ↑/↓ on the runs card: from the focused run, the next or previous one that has
// a chat to open, in the order the card shows them. Pure, so the card's order
// is the only thing that decides where the arrow goes.

export interface NavRun {
  key: string;
  /** Absent for a fire with no chat yet (queued, or a held fire). */
  chatId?: string | undefined;
}

export function stepRun(runs: readonly NavRun[], fromKey: string, dir: 1 | -1): NavRun | null {
  const from = runs.findIndex((r) => r.key === fromKey);
  if (from === -1) return null;
  for (let i = from + dir; i >= 0 && i < runs.length; i += dir) {
    if (runs[i]?.chatId !== undefined) return runs[i] ?? null;
  }
  return null;
}
