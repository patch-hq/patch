// The one way this page reloads to fetch the current bundle: when the server
// refuses its hello as too old (CLOSE_CLIENT_TOO_OLD) and when a frame cannot be
// decoded (ws.ts reloadOnWireMismatch). A reload that did not help — the page came
// back and hit the same thing inside the window — is not repeated; the person is
// told to update instead.

const KEY = 'patch.clientTooOldReloadAt';
/** A second refusal inside this window of a reload means the reload did not fix it. */
export const RELOAD_GUARD_MS = 10 * 60_000;

export function reloadForCurrentBundle(
  now: number = Date.now(),
  storage: Pick<Storage, 'getItem' | 'setItem'> = sessionStorage,
  reload: () => void = () => window.location.reload(),
): 'reloading' | 'loop-guard' {
  const last = Number(storage.getItem(KEY));
  if (Number.isFinite(last) && last > 0 && now - last < RELOAD_GUARD_MS) return 'loop-guard';
  storage.setItem(KEY, String(now));
  reload();
  return 'reloading';
}

/** Test seam: forget the last reload. */
export function __resetReloadGuardForTests(): void {
  sessionStorage.removeItem(KEY);
}
