// signInStore — new devices asking to sign in, waiting on an Allow / Deny from
// this (already signed-in) surface. The server owns the requests; this mirrors
// `signin.requested` / `signin.resolved` and the `pending` list.

import { create } from 'zustand';
import type { SignInContext } from '@patch/wire';

export interface SignInRequestRow {
  id: string;
  label: string;
  expiresAt: number;
  /** What the server saw of the asking device; absent on the live event, filled by the pending list. */
  context?: SignInContext;
}

interface SignInStoreState {
  requests: SignInRequestRow[];
  add(request: SignInRequestRow): void;
  /** Make the list exactly what the server says is pending. */
  replace(requests: SignInRequestRow[]): void;
  remove(id: string): void;
  reset(): void;
}

export const useSignInStore = create<SignInStoreState>((set) => ({
  requests: [],
  add: (request) =>
    set((s) => ({
      requests: [...s.requests.filter((r) => r.id !== request.id), request],
    })),
  replace: (requests) => set({ requests }),
  remove: (id) => set((s) => ({ requests: s.requests.filter((r) => r.id !== id) })),
  reset: () => set({ requests: [] }),
}));
