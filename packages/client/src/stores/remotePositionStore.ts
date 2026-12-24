// The last position another surface reported (spec/05 § Handover). A surface decides what to do
// with it: whether it is in use, whether it is its own echo, what to open. This only holds it.

import { createAccountStore } from './accountStore.js';
import type { ViewPage } from '@patch/wire';

export interface RemotePosition {
  page: ViewPage;
  id?: string;
  seq?: number;
  surfaceId: string;
  surfaceKind?: string;
  /** Server stamp of when the position was reported. */
  updatedAt: number;
  /** It came as the snapshot sent when the socket connected, not as a live move. */
  snapshot: boolean;
}

export const useRemotePositionStore = createAccountStore<{ remote: RemotePosition | null }>(() => ({
  remote: null,
}));
