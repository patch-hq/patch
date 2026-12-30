import { useEffect, useState } from 'react';

/** The keyboard's side of an open composer menu. */
export interface MenuKeys {
  size: number;
  activeIndex: number;
  setIndex(i: number): void;
  move(delta: number): void;
  /** Takes the highlighted row. */
  pick(): void;
  dismiss(): void;
}

/** Whether a composer menu is open for the token being typed, and which of its rows is highlighted. */
export function useMenuState(query: string | null) {
  const [dismissed, setDismissed] = useState(false);
  const [index, setIndex] = useState(0);
  useEffect(() => setIndex(0), [query]);
  const dismiss = (): void => setDismissed(true);
  return {
    open: query !== null && !dismissed,
    dismiss,
    reopen: () => setDismissed(false),
    keys<T>(rows: readonly T[], take: (row: T) => void): MenuKeys {
      const activeIndex = Math.min(index, Math.max(0, rows.length - 1));
      const active = rows[activeIndex];
      return {
        size: rows.length,
        activeIndex,
        setIndex,
        move: (delta) => setIndex((i) => (i + delta + rows.length) % rows.length),
        pick: () => active !== undefined && take(active),
        dismiss,
      };
    },
  };
}
