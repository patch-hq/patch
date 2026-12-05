// A sign-in this app started finishes in the person's browser; a toast confirms
// it when the account connects. Only then: a host restarting also reports its
// accounts going from disconnected to connected, which is not a sign-in.

/** Long enough to sign in, short enough that a later reconnect is not mistaken for it. */
const WINDOW_MS = 15 * 60 * 1000;

let startedAt: number | null = null;

/** The person has just opened a sign-in page from this app. */
export function noteSignInStarted(now: number = Date.now()): void {
  startedAt = now;
}

/** True once, for an account connecting soon after a sign-in this app started. */
export function takeSignInConfirm(now: number = Date.now()): boolean {
  if (startedAt === null || now - startedAt > WINDOW_MS) return false;
  startedAt = null;
  return true;
}
