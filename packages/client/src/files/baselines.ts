// The text each open file is compared against: its content at git HEAD (spec/14 § A file tab).
//
// A file with no baseline (not in a repository, or not in HEAD) is edited plainly. HEAD moves
// only when something commits, which no event announces; the surface asks again when the file's
// version changes and when its tab comes back on screen.

import { createAccountStore } from '../stores/accountStore.js';
import { api } from '../rest/endpoints/index.js';
import { fileKey } from './keys.js';

interface BaselineState {
  /** The HEAD text per file; null once HEAD is known to have none. Absent until the first read. */
  byFile: Record<string, string | null>;
  /** Why the last read failed. */
  errors: Record<string, string>;
  load(hostId: string, path: string): Promise<void>;
  _reset(): void;
}

export const useBaselineStore = createAccountStore<BaselineState>((set) => ({
  byFile: {},
  errors: {},
  async load(hostId, path) {
    const key = fileKey(hostId, path);
    try {
      const head = await api.hostFileHead(hostId, path);
      set((s) => ({
        byFile: { ...s.byFile, [key]: head.hasBaseline ? (head.content ?? '') : null },
        errors: { ...s.errors, [key]: '' },
      }));
    } catch (err) {
      set((s) => ({
        errors: { ...s.errors, [key]: err instanceof Error ? err.message : String(err) },
      }));
    }
  },
  _reset: () => set({ byFile: {}, errors: {} }),
}));
