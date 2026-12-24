// The batch (spec/14 § Batch mode). The batch itself is server-owned (`BatchStore` on the server,
// `GET /api/batch`) and account-wide: this store is a thin polling mirror of that REST resource,
// plus the local "start picker open" flag (`mode`). It computes nothing; the server decides when
// to check in and suppresses the per-chat doorbell for a member (spec/09 § Chat completion).

import { createAccountStore } from './accountStore.js';
import { api } from '../rest/endpoints/index.js';
import type { BatchCheckInChoice, BatchRecord, BatchResponse } from '../rest/endpoints/glance.js';
import { useExperimental } from './preferencesStore.js';

/** `batch` is the start picker the view dropdown opens; a running batch needs no mode (see `useBatchView`). */
export type BatchMode = 'regular' | 'batch';

interface BatchState {
  mode: BatchMode;
  batch: BatchRecord | null;
  carryover: string[];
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

/**
 * Bumped when a change (start / remove / check in / mark opened) begins and
 * again when it lands. A poll that was in flight across either was answered
 * from before the change and must not overwrite it; the next poll corrects.
 */
let changeEpoch = 0;

export const useBatchStore = createAccountStore<BatchState>((set, get) => {
  // A batch ending hands the Chats tab back to the normal list, not to the start picker.
  const settle = (next: BatchResponse): void => {
    const ended = get().batch !== null && next.batch === null;
    set({
      batch: next.batch,
      carryover: next.carryover,
      loaded: true,
      ...(ended ? { mode: 'regular' as const } : {}),
    });
  };
  const apply = async (request: Promise<BatchResponse>): Promise<void> => {
    changeEpoch++;
    try {
      settle(await request);
    } finally {
      changeEpoch++;
    }
  };
  return {
    mode: 'regular',
    batch: null,
    carryover: [],
    loaded: false,

    setMode(m) {
      set({ mode: m });
    },

    async refresh() {
      const epoch = changeEpoch;
      const res = await api.getBatch();
      if (epoch !== changeEpoch) return;
      settle(res);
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
      changeEpoch++;
      set({ mode: 'regular', batch: null, carryover: [], loaded: false });
    },
  };
});

/** Whether the surface shows the batch view: always while one runs, else only when the dropdown opened the start picker. */
export function useBatchView(): { running: boolean; shown: boolean } {
  const enabled = useExperimental('experimentalBatch');
  const running = useBatchStore((s) => s.batch !== null) && enabled;
  const picking = useBatchStore((s) => s.mode === 'batch') && enabled;
  return { running, shown: running || picking };
}
