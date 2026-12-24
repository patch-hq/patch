// The Changed list: the files agents edited, newest first, one per path (spec/02 § Agent changes).
// The host's list seeds it and the host's activity events keep it current.

import type { HostFileChange } from '@patch/wire';
import { createAccountStore } from '../stores/accountStore.js';
import { api } from '../rest/endpoints/index.js';

/** The longest list the host keeps; the surface keeps no more. */
export const CHANGES_MAX = 200;

interface ChangesState {
  byHost: Record<string, readonly HostFileChange[]>;
  /** Replace the list with the host's. */
  load(hostId: string): Promise<void>;
  /** An agent started or finished writing `change.path`. */
  note(hostId: string, change: HostFileChange): void;
  _reset(): void;
}

export const useChangesStore = createAccountStore<ChangesState>((set) => ({
  byHost: {},
  async load(hostId) {
    const { changes } = await api.hostFileRecent(hostId);
    set((s) => ({ byHost: { ...s.byHost, [hostId]: changes } }));
  },
  note(hostId, change) {
    set((s) => ({
      byHost: {
        ...s.byHost,
        [hostId]: [change, ...(s.byHost[hostId] ?? []).filter((c) => c.path !== change.path)].slice(
          0,
          CHANGES_MAX,
        ),
      },
    }));
  },
  _reset: () => set({ byHost: {} }),
}));
