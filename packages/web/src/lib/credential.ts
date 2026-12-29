// Credential persistence. A browser stores its EdDSA-JWT bearer in localStorage
// under a fixed key; the desktop app's shell keeps it for the page. NO FALLBACK:
// with no credential we show the pairing screen, never the app without auth.
//
// DEV-only: a `?credential=<jwt>` query param immediately persists the
// credential. Useful for the test stack. Gated behind import.meta.env.DEV.

import { JOBS_CACHE_KEY } from '@patch/client';
import { getDesktopBridge } from './desktopBridge.js';

const APP_STORAGE_KEY = 'patch.credential.v1';
let STORAGE_KEY = APP_STORAGE_KEY;

/**
 * The display page (`/app/screen.html`) keeps its own device token under its own
 * key, so a screen opened in a browser that is also signed in to the app does
 * not replace that sign-in. Everything that reads the credential then reads it.
 */
export function useCredentialStorageKey(key: string): void {
  STORAGE_KEY = key;
}

/**
 * A credential must be a 3-part JWT whose payload carries a `surface_id` claim.
 * Anything else — most commonly a host *pairing code* pasted into the
 * credential box by mistake — is NOT a credential. We check the shape (not the
 * signature; the server verifies that) so we can reject garbage up front instead
 * of storing it, mounting the app, and looping forever on "invalid credential".
 */
export function isWellFormedCredential(jwt: string): boolean {
  const parts = jwt.trim().split('.');
  const rawPayload = parts[1];
  if (parts.length !== 3 || rawPayload === undefined || rawPayload.length === 0) return false;
  try {
    const payload = rawPayload.replace(/-/g, '+').replace(/_/g, '/');
    const json = JSON.parse(atob(payload)) as { surface_id?: unknown };
    return typeof json.surface_id === 'string';
  } catch {
    return false;
  }
}

/** The desktop shell's store, where that is what keeps this page's credential. */
const shell = () => (STORAGE_KEY === APP_STORAGE_KEY ? getDesktopBridge()?.signIn : undefined);

/** Calls `cb` when another tab or window changes the credential; returns the unsubscribe. */
export function onCredentialChange(cb: () => void): () => void {
  const kept = shell();
  if (kept) return kept.onChange(cb);
  const on = (e: StorageEvent): void => {
    if (e.key === STORAGE_KEY) cb();
  };
  window.addEventListener('storage', on);
  return () => window.removeEventListener('storage', on);
}

/** The id of the account `jwt` belongs to (its `sub`), or undefined when `jwt` is absent or names none. */
export function accountIdOf(jwt: string | null): string | undefined {
  const payload = jwt?.split('.')[1];
  if (payload === undefined || payload.length === 0) return undefined;
  try {
    const { sub } = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as {
      sub?: unknown;
    };
    return typeof sub === 'string' ? sub : undefined;
  } catch {
    return undefined;
  }
}

export function loadCredential(): string | null {
  try {
    const kept = shell();
    const v = kept ? kept.credential() : window.localStorage.getItem(STORAGE_KEY);
    if (v === null || v.length === 0) return null;
    // Self-heal: a malformed stored value (e.g. a pasted pairing code) would
    // otherwise mount the app and flicker-loop on auth rejection. Drop it and
    // fall back to the pairing screen.
    if (!isWellFormedCredential(v)) {
      forget();
      return null;
    }
    return v;
  } catch {
    return null;
  }
}

export function saveCredential(jwt: string): void {
  const kept = shell();
  if (kept) return kept.save(jwt);
  window.localStorage.setItem(STORAGE_KEY, jwt);
  // An older shell hands this page its remembered credential on every launch;
  // keep that copy the one the page is actually using.
  getDesktopBridge()?.syncCredential?.(jwt);
}

function forget(): void {
  const kept = shell();
  if (kept) kept.save(null);
  else window.localStorage.removeItem(STORAGE_KEY);
}

export function clearCredential(): void {
  forget();
  // The jobs read cache (jobsCache.ts) belongs to the signed-in account.
  window.localStorage.removeItem(JOBS_CACHE_KEY);
}

/**
 * Decode the surface identity claims carried in the stored credential JWT.
 *
 * The surface credential is the authenticated identity — the server's own
 * `requireAuth` trusts the `surface_id` claim — so the credential is the
 * canonical, always-present source of this surface's id/kind. We read it from
 * the JWT rather than `/api/auth/me`'s `surface` field, which the server only
 * populates when its in-memory registry already knows the surface and is
 * therefore not guaranteed present (Fastify omits an `undefined` value).
 *
 * No signature verification here — the server verifies on every request; this
 * is purely to read our own already-trusted claims. Returns null if no
 * credential is stored or the JWT can't be parsed.
 */
export function decodeSurfaceClaims(): {
  surfaceId: string;
  surfaceKind: string;
} | null {
  const jwt = loadCredential();
  if (!jwt) return null;
  const parts = jwt.split('.');
  const rawPayload = parts[1];
  /* v8 ignore next -- defensive only: `jwt` came from loadCredential(), which already ran isWellFormedCredential's identical 3-part-with-payload shape check and only returns non-null on success, so this guard's true branch can't be reached via the public API. */
  if (parts.length !== 3 || rawPayload === undefined) return null;
  try {
    const payload = rawPayload.replace(/-/g, '+').replace(/_/g, '/');
    const json = JSON.parse(atob(payload)) as {
      surface_id?: unknown;
      surface_kind?: unknown;
    };
    /* v8 ignore next -- defensive only: isWellFormedCredential (run inside loadCredential() above) already required `typeof surface_id === 'string'` over this same parsed payload, so this guard's true branch can't be reached via the public API. */
    if (typeof json.surface_id !== 'string') return null;
    return {
      surfaceId: json.surface_id,
      surfaceKind: typeof json.surface_kind === 'string' ? json.surface_kind : 'web',
    };
    /* v8 ignore next 3 -- defensive only: this catch re-runs the exact atob+JSON.parse isWellFormedCredential already ran successfully over the same payload inside loadCredential() above, so it can't throw via the public API. */
  } catch {
    return null;
  }
}

/**
 * Honour `?credential=<jwt>` ONLY in dev. Strips the param from the URL after
 * persisting so a refresh doesn't replay it.
 */
export function maybeAcceptDevCredential(): string | null {
  if (!import.meta.env.DEV) {
    // Production bundles must never accept the credential query param. Make
    // the silent ignore loud so anyone testing in prod sees the warning.
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      if (url.searchParams.has('credential')) {
        console.warn(
          '[patch] ?credential= query param is dev-only and IGNORED in this production bundle. ' +
            'Pair this surface via the pairing flow instead.',
        );
      }
    }
    return null;
  }
  const url = new URL(window.location.href);
  const jwt = url.searchParams.get('credential');
  if (!jwt) return null;
  saveCredential(jwt);
  url.searchParams.delete('credential');
  window.history.replaceState({}, '', url.toString());
  return jwt;
}

/**
 * The credential the desktop shell has for this page, if any (spec/05 § Desktop first run). It comes
 * over the shell's bridge, never in the address, which any link can set. The caller stores it
 * (`pairCredential`), because storing it may mean leaving another account first.
 */
export async function takeHandedCredential(): Promise<string | null> {
  const bridge = getDesktopBridge();
  const jwt = bridge?.signIn
    ? bridge.signIn.credential()
    : ((await bridge?.takeCredential?.()) ?? null);
  if (jwt !== null && !isWellFormedCredential(jwt)) {
    throw new Error('The desktop app handed over something that is not a credential');
  }
  return jwt;
}
