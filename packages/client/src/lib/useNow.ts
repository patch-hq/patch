import { useEffect, useState } from 'react';

/**
 * The current time, re-read every `intervalMs` while `active`. With `until`, it
 * stops on its own once it has read a time at or past it, so the last value it
 * returns is never short of `until`.
 */
export function useNow(active = true, intervalMs = 1000, until = Infinity): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const tick = (): void => {
      const t = Date.now();
      setNow(t);
      if (t >= until) clearInterval(timer);
    };
    const timer = setInterval(tick, intervalMs);
    tick();
    return () => clearInterval(timer);
  }, [active, intervalMs, until]);
  return now;
}
