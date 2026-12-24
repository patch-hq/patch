// Whether the account's memories changed since a Memories page last read them
// (`memories.changed`, spec/02 § Memories). The page reads its list again when
// `version` moves.

import { createAccountStore } from '@patch/client';

interface MemoriesState {
  version: number;
  changed(): void;
}

export const useMemoriesStore = createAccountStore<MemoriesState>((set) => ({
  version: 0,
  changed() {
    set((s) => ({ version: s.version + 1 }));
  },
}));
