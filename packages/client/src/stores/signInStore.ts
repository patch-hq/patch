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
  /** Counts live arrivals, so a fetch can tell which requests it cannot have seen. */
  seq: number;
  arrived: Record<string, number>;
  add(request: SignInRequestRow): void;
  /**
   * Make the list what the server says is pending, but keep a request that arrived live after
   * `since` (the `seq` read before the fetch began): the list was cut before it existed.
   */
  replace(requests: SignInRequestRow[], since: number): void;
  remove(id: string): void;
  reset(): void;
}

export const useSignInStore = create<SignInStoreState>((set) => ({
  requests: [],
  seq: 0,
  arrived: {},
  add: (request) =>
    set((s) => ({
      requests: [...s.requests.filter((r) => r.id !== request.id), request],
      seq: s.seq + 1,
      arrived: { ...s.arrived, [request.id]: s.seq + 1 },
    })),
  replace: (requests, since) =>
    set((s) => {
      const listed = new Set(requests.map((r) => r.id));
      const late = s.requests.filter((r) => !listed.has(r.id) && (s.arrived[r.id] ?? 0) > since);
      return { requests: [...requests, ...late] };
    }),
  remove: (id) => set((s) => ({ requests: s.requests.filter((r) => r.id !== id) })),
  reset: () => set({ requests: [], seq: 0, arrived: {} }),
}));
