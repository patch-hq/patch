// batchStore — spec/14 § Batch mode. The batch itself is server-owned
// (`BatchStore` on the server, `GET /api/batch`): this store is a thin,
// polling mirror of that REST resource, plus the local "start picker open" flag.
//
// There is nothing to compute here — no ready/done derivation, no
// notification-firing decision — because the server already decides when to
// check in and already suppresses the per-chat doorbell for a member
// (spec/09 § Chat completion). This store only shows what the server says.

import type { BatchCheckInChoice, BatchRecord, BatchResponse } from '@patch/client';
import { create } from 'zustand';
import { useExperimental } from './preferencesStore.js';
import { api } from '../api/rest.js';

/** `batch` is the start picker the view dropdown opens; a running batch needs no mode (see `useBatchView`). */
export type BatchMode = 'regular' | 'batch';

interface BatchState {
  mode: BatchMode;
  batch: BatchRecord | null;
  carryover: string[];
  /** True once the first `refresh()` has landed — distinguishes "no batch
   *  running" from "haven't asked the server yet" so the panel doesn't flash
   *  the empty state before the real answer arrives. */
  loaded: boolean;

  setMode(m: BatchMode): void;
  refresh(): Promise<void>;
  start(checkIn: BatchCheckInChoice): Promise<void>;
  removeMember(chatId: string): Promise<void>;
  checkInNow(): Promise<void>;
  end(): Promise<void>;
  markOpened(chatId: string): Promise<void>;

  // Test / lifecycle helper.
  _reset(): void;
}

export const useBatchStore = create<BatchState>((set, get) => {
  // A batch ending hands the sidebar back to the normal list, not to the start picker.
  const settle = (next: BatchResponse): void => {
    const ended = get().batch !== null && next.batch === null;
    set({
      batch: next.batch,
      carryover: next.carryover,
      loaded: true,
      ...(ended ? { mode: 'regular' as const } : {}),
    });
  };
  const apply = async (request: Promise<BatchResponse>): Promise<void> => settle(await request);
  return {
    mode: 'regular',
    batch: null,
    carryover: [],
    loaded: false,

    setMode(m) {
      set({ mode: m });
    },

    async refresh() {
      await apply(api.getBatch());
    },

    async start(checkIn) {
      await apply(api.startBatch(checkIn));
    },

    async removeMember(chatId) {
      await apply(api.removeBatchMember(chatId));
    },

    async checkInNow() {
      await apply(api.checkInBatchNow());
    },

    async end() {
      await apply(api.endBatch());
    },

    async markOpened(chatId) {
      await apply(api.markBatchOpened(chatId));
    },

    _reset() {
      set({ mode: 'regular', batch: null, carryover: [], loaded: false });
    },
  };
});

/** Whether the sidebar shows the batch view: always while one runs, else only when the dropdown opened the start picker. */
export function useBatchView(): { running: boolean; shown: boolean } {
  const enabled = useExperimental('experimentalBatch');
  const running = useBatchStore((s) => s.batch !== null) && enabled;
  const picking = useBatchStore((s) => s.mode === 'batch') && enabled;
  return { running, shown: running || picking };
}
