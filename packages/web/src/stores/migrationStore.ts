// Whether the server is migrating its records, and how far it has got. Null when it is not, or not known to be.
import { create } from 'zustand';
import type { MigratingStatus } from '@patch/wire';

interface MigrationState {
  status: MigratingStatus | null;
  set: (status: MigratingStatus | null) => void;
}

export const useMigrationStore = create<MigrationState>((set) => ({
  status: null,
  set: (status) => set({ status }),
}));
