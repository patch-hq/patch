// Whether a phone is paired to this account: the first-run pairing step waits
// on it, and Getting started ticks "Pair your phone" from it. The device list
// is not pushed, so a caller that is waiting for the pairing says how often the
// settings store should read it again; every other caller sees what the store holds.
import { useEffect } from 'react';
import { usePreferencesStore } from '@patch/client';

/** Null until the account's device list has loaded. */
export function usePairedPhone(pollMs?: number): boolean | null {
  const paired = usePreferencesStore(
    (s) => s.details?.devices.some((d) => d.surfaceKind === 'mobile') ?? null,
  );
  useEffect(() => {
    if (pollMs === undefined) return;
    const read = (): void => void usePreferencesStore.getState().load();
    read();
    const t = setInterval(read, pollMs);
    return () => clearInterval(t);
  }, [pollMs]);
  return paired;
}
