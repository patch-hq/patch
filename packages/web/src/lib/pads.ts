// The Pads as this device holds them: the list and each Pad come from the device copy, with the
// person's rename still waiting to go laid over it.
import { useCallback, useMemo } from 'react';
import type { PadView } from '@patch/wire';
import { padCopy, padsCopy, useLaneChanges, useLoad, type LoadView } from '@patch/client';
import { useRefreshOnDrain } from './useRefreshOnDrain.js';
import { useRefreshWhenUp } from './useRefreshWhenUp.js';

/** The Pad list; undefined until the server has answered once on this device. */
export function usePads(everyMs?: number): PadView[] | undefined {
  const copy = padsCopy();
  useRefreshWhenUp(copy, everyMs);
  return copy.use((c) => c.value?.pads);
}

/** Why the server refused the list, only while this device holds no list at all. */
export function usePadsError(): string | null {
  return padsCopy().use((c) => (c.value ? null : c.error));
}

export function refreshPads(): Promise<void> {
  return padsCopy().refresh();
}

export interface PadState {
  pad: PadView | undefined;
  /** Why the latest refresh was refused, with whatever the device holds still shown. */
  error: string | null;
  /** What the pane draws until there is a Pad (spec/12 § Loading). */
  view: LoadView;
  retry(): Promise<void>;
  refresh(): Promise<void>;
}

export function usePad(padId: string, everyMs?: number): PadState {
  const copy = padCopy(padId);
  useRefreshWhenUp(copy, everyMs);
  const value = copy.use((c) => c.value);
  const error = copy.use((c) => c.error);
  const { view, retry } = useLoad(copy);
  const changes = useLaneChanges(padId);
  const settled = useCallback(() => {
    void copy.refresh();
    void padsCopy().refresh();
  }, [copy]);
  useRefreshOnDrain(changes.length, settled);
  const pad = useMemo(
    () =>
      changes.reduce<PadView | undefined>((p, c) => {
        if (!p || c.entry.kind !== 'change' || c.entry.name !== 'pad.patch') return p;
        const { name } = c.entry.body as { name?: string };
        return name === undefined ? p : { ...p, name };
      }, value),
    [value, changes],
  );
  return { pad, error, view, retry, refresh: copy.refresh };
}
