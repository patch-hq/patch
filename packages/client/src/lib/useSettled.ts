import { useEffect, useState } from 'react';

/** How long a chat row's badge or preview must be quiet before it shows its new value. */
export const ROW_SETTLE_MS = 250;

/** `target`, held back until it has stopped changing for `delayMs`, so a burst of updates lands once. */
export function useSettled<T>(target: T, delayMs: number): T {
  const [shown, setShown] = useState(target);
  useEffect(() => {
    if (target === shown) return;
    const t = setTimeout(() => setShown(target), delayMs);
    return () => clearTimeout(t);
  }, [target, shown, delayMs]);
  return shown;
}
