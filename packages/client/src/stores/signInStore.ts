// signInStore — new devices asking to sign in, and this (already signed-in)
// surface's answer to them (spec/10 § Sign-in by approval). The server owns the
// requests; this mirrors `signin.requested` / `signin.resolved` and the
// `pending` list. The approval itself — Allow, Deny, the code, the "signed in"
// moment — lives here too, so the web dialog and the phone's sheet are two
// drawings of one flow rather than two copies of it.

import { createAccountStore } from './accountStore.js';
import type { SignInContext, SignInOutcome } from '@patch/wire';

export interface SignInRequestRow {
  id: string;
  label: string;
  expiresAt: number;
  /** What the server saw of the asking device; absent on the live event, filled by the pending list. */
  context?: SignInContext;
}

/** The calls the approval makes; each surface hands in its own REST client. */
export interface SignInApi {
  signInPending(): Promise<{ requests: SignInRequestRow[] }>;
  signInApprove(id: string): Promise<{ code: string; label: string }>;
  signInDeny(id: string): Promise<unknown>;
  /** Whether a failed answer means the request is gone (404: expired, or superseded). */
  isGone(error: unknown): boolean;
}

/** The code this surface revealed, waiting for the new device to type it. */
export interface ShownCode {
  id: string;
  label: string;
  code: string;
  expiresAt: number;
}

/** What the approval shows now: a request to answer, its code, that it signed in, or nothing. */
export type ApprovalView =
  | { kind: 'request'; request: SignInRequestRow }
  | { kind: 'code'; shown: ShownCode }
  | { kind: 'signed-in'; label: string }
  | null;

/** How long "<device> is signed in" stays before the dialog closes itself. */
export const SIGNED_IN_SHOWN_MS = 2000;

interface SignInStoreState {
  requests: SignInRequestRow[];
  /** Counts live arrivals, so a fetch can tell which requests it cannot have seen. */
  seq: number;
  arrived: Record<string, number>;
  shown: ShownCode | null;
  /** The device that just signed in with this surface's code. */
  signedIn: string | null;
  busy: boolean;
  error: string | null;
  add(request: SignInRequestRow): void;
  /**
   * Make the list what the server says is pending, but keep a request that arrived live after
   * `since` (the `seq` read before the fetch began): the list was cut before it existed.
   */
  replace(requests: SignInRequestRow[], since: number): void;
  remove(id: string): void;
  /**
   * `signin.resolved`: the request leaves the list, and a code showing for it
   * closes on any outcome after `approved` — saying so when the device signed in.
   */
  resolved(id: string, outcome: SignInOutcome | undefined): void;
  /** Read what the server has waiting. A failure is logged, not shown: the connection line says the server is unreachable. */
  refresh(api: SignInApi): Promise<void>;
  allow(api: SignInApi, request: SignInRequestRow): Promise<void>;
  deny(api: SignInApi, id: string): Promise<void>;
  /** Withdraw an approval: the code stops working and the asking device is told it was denied. */
  cancel(api: SignInApi): Promise<void>;
  dismissError(): void;
  reset(): void;
}

let signedInTimer: ReturnType<typeof setTimeout> | null = null;

function clearSignedInTimer(): void {
  if (signedInTimer !== null) clearTimeout(signedInTimer);
  signedInTimer = null;
}

export const useSignInStore = createAccountStore<SignInStoreState>((set, get) => ({
  requests: [],
  seq: 0,
  arrived: {},
  shown: null,
  signedIn: null,
  busy: false,
  error: null,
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
  resolved: (id, outcome) => {
    get().remove(id);
    const shown = get().shown;
    if (shown === null || shown.id !== id || outcome === undefined || outcome === 'approved') {
      return;
    }
    if (outcome !== 'signed-in') {
      set({ shown: null });
      return;
    }
    clearSignedInTimer();
    set({ shown: null, signedIn: shown.label });
    signedInTimer = setTimeout(() => {
      signedInTimer = null;
      set({ signedIn: null });
    }, SIGNED_IN_SHOWN_MS);
  },
  refresh: async (api) => {
    const since = get().seq;
    try {
      const r = await api.signInPending();
      get().replace(r.requests, since);
    } catch (e) {
      console.error(`Could not check for sign-in requests: ${(e as Error).message}`);
    }
  },
  allow: (api, request) =>
    answer(api, request.id, async () => {
      const r = await api.signInApprove(request.id);
      set({
        shown: { id: request.id, label: r.label, code: r.code, expiresAt: request.expiresAt },
      });
    }),
  deny: (api, id) =>
    answer(api, id, async () => {
      await api.signInDeny(id);
    }),
  cancel: async (api) => {
    const shown = get().shown;
    if (shown === null) return;
    set({ busy: true, error: null });
    try {
      await api.signInDeny(shown.id);
      set({ shown: null });
    } catch (e) {
      if (api.isGone(e)) set({ shown: null });
      else set({ error: (e as Error).message });
    } finally {
      set({ busy: false });
    }
  },
  dismissError: () => set({ error: null }),
  reset: () => {
    clearSignedInTimer();
    set({
      requests: [],
      seq: 0,
      arrived: {},
      shown: null,
      signedIn: null,
      busy: false,
      error: null,
    });
  },
}));

async function answer(api: SignInApi, id: string, call: () => Promise<void>): Promise<void> {
  const store = useSignInStore;
  store.setState({ busy: true, error: null });
  try {
    await call();
    store.getState().remove(id);
  } catch (e) {
    if (api.isGone(e)) {
      // Gone for good (expired, or superseded by the device's newer request):
      // drop it and show whatever the server still has waiting.
      store.getState().remove(id);
      await store.getState().refresh(api);
    } else {
      store.setState({ error: (e as Error).message });
    }
  } finally {
    store.setState({ busy: false });
  }
}

/**
 * What the approval shows at `now`: the device that just signed in, else the
 * code still in time, else the first request still in time. A code past its
 * request's expiry has stopped working, so it is no longer shown.
 */
export function approvalView(
  s: Pick<SignInStoreState, 'requests' | 'shown' | 'signedIn'>,
  now: number,
): ApprovalView {
  if (s.signedIn !== null) return { kind: 'signed-in', label: s.signedIn };
  if (s.shown !== null && s.shown.expiresAt > now) return { kind: 'code', shown: s.shown };
  // The newest request first: every request lives as long, so it is the one that ends last.
  // An abandoned one (a tab closed mid-sign-in) must not stand in front of the device waiting now.
  const live = s.requests.filter((r) => r.expiresAt > now);
  if (live.length === 0) return null;
  const request = live.reduce((a, b) => (b.expiresAt > a.expiresAt ? b : a));
  return { kind: 'request', request };
}

/** Ids of waiting requests whose context has not loaded: a change means fetch the list. */
export function requestsLackingContext(requests: SignInRequestRow[]): string {
  return requests
    .filter((r) => r.context === undefined)
    .map((r) => r.id)
    .join(',');
}
