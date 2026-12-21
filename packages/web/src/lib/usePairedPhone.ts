// Whether a phone is paired to this account: the first-run pairing step waits
// on it, and Getting started ticks "Pair your phone" from it. The device list
// is not pushed, so the settings store reads it again while the step is open.
import { useEffect } from 'react';
import { usePreferencesStore } from '@patch/client';

/** Null until the account's device list has loaded. */
export function usePairedPhone(pollMs = 15_000): boolean | null {
  const paired = usePreferencesStore(
    (s) => s.details?.devices.some((d) => d.surfaceKind === 'mobile') ?? null,
  );
  useEffect(() => {
    const read = (): void => void usePreferencesStore.getState().load();
    read();
    const t = setInterval(read, pollMs);
    return () => clearInterval(t);
  }, [pollMs]);
  return paired;
}
