import { useEffect } from 'react';
import { useLink, type DeviceCopy } from '@patch/client';

/**
 * Asks the server for a copy's newer answer on mount and whenever the link comes back, and every
 * `everyMs` while it is up for a copy nothing pushes. A failed ask leaves the copy as it was. Nothing
 * is asked while `enabled` is false.
 */
export function useRefreshWhenUp(
  copy: DeviceCopy<never> | DeviceCopy<unknown>,
  everyMs?: number,
  enabled = true,
): void {
  const link = useLink();
  useEffect(() => {
    if (!enabled || link !== 'up') return;
    void copy.refresh();
    if (everyMs === undefined) return;
    const timer = setInterval(() => void copy.refresh(), everyMs);
    return () => clearInterval(timer);
  }, [link, copy, everyMs, enabled]);
}
