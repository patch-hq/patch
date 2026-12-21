// A View as this device holds it, with the person's marks still waiting to go laid over it.
import { useCallback, useMemo } from 'react';
import {
  deviceCopy,
  useLaneChanges,
  type DeviceCopy,
  type ViewJson,
  type ViewMark,
} from '@patch/client';
import { api } from '../api/rest.js';
import { useRefreshOnDrain } from './useRefreshOnDrain.js';
import { useRefreshWhenUp } from './useRefreshWhenUp.js';

const POLL_MS = 2000;

/** Views whose next refresh must read the whole View: a mark or Send of the person's has just landed, and an unchanged revision would not carry it. */
const wantsWhole = new Set<string>();

/** Asks only for what changed since the copy held; an unchanged answer keeps it. */
export const viewCopy = (viewId: string): DeviceCopy<ViewJson> => {
  const copy: DeviceCopy<ViewJson> = deviceCopy<ViewJson>(`view:${viewId}`, async () => {
    const held = copy.use.getState().value;
    if (!held || wantsWhole.delete(viewId)) return api.getView(viewId);
    const next = await api.pollView(viewId, held.rev);
    return 'unchanged' in next ? { ...held, unsent: next.unsent } : next;
  });
  return copy;
};

export interface ViewState {
  view: ViewJson | undefined;
  error: string | null;
  /** The marks waiting to reach the server, and whether Send is waiting too. */
  waiting: { marks: number; send: boolean };
}

export function useView(viewId: string): ViewState {
  const copy = viewCopy(viewId);
  useRefreshWhenUp(copy, POLL_MS);
  const held = copy.use((c) => c.value);
  const error = copy.use((c) => c.error);
  const changes = useLaneChanges(viewId);
  const whole = useCallback(() => {
    wantsWhole.add(viewId);
    void copy.refresh();
  }, [viewId, copy]);
  useRefreshOnDrain(changes.length, whole);
  return useMemo(() => {
    const marks: Record<string, ViewMark> = { ...held?.marks };
    const touched = new Set<string>();
    let send = false;
    for (const { entry } of changes) {
      if (entry.kind !== 'change') continue;
      if (entry.name === 'view.send') send = true;
      if (entry.name !== 'view.mark') continue;
      const b = entry.body as { itemId: string; verdict?: 'yes' | 'no' | null; note?: string };
      touched.add(b.itemId);
      marks[b.itemId] = {
        ...marks[b.itemId],
        ...(b.verdict !== undefined ? { verdict: b.verdict } : {}),
        ...(b.note !== undefined ? { note: b.note } : {}),
      } as ViewMark;
    }
    return {
      view: held && { ...held, marks },
      error,
      waiting: { marks: touched.size, send },
    };
  }, [held, error, changes]);
}
