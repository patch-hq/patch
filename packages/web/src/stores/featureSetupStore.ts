// Which first-use setup window is open (spec/07 § First use). One window at a
// time; opening another replaces it.

import { create } from 'zustand';
import type { FeatureSetupRequest } from '../lib/featureSetup.js';

interface FeatureSetupState {
  request: FeatureSetupRequest | null;
  open(request: FeatureSetupRequest): void;
  close(): void;
}

export const useFeatureSetupStore = create<FeatureSetupState>((set) => ({
  request: null,
  open: (request) => set({ request }),
  close: () => set({ request: null }),
}));
