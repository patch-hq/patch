// Whether a phone is paired to this account: the first-run pairing step waits
// on it, and Getting started ticks "Pair your phone" from it. Plain polling
// rather than a query, so the sidebar card needs no query client of its own.
import { useEffect, useState } from 'react';
import { api } from '../api/rest.js';

/** Null until the account's device list has loaded (or while it cannot be read). */
export function usePairedPhone(pollMs = 15_000): boolean | null {
  const [paired, setPaired] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    const read = (): void => {
      api.settings().then(
        (s) => {
          if (live) setPaired(s.devices.some((d) => d.surfaceKind === 'mobile'));
        },
        (e: unknown) => console.warn('could not read linked devices', e),
      );
    };
    read();
    const t = setInterval(read, pollMs);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [pollMs]);
  return paired;
}
