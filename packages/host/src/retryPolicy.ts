// The retry policy, in one place. A failure that is safe to go on from is one of four classes, and a
// failure that names a permanent cause is none of them and fails at once (`decideFailure`).
//
//   credit   no account the chat may use has credit: wait for an event that says some is back (the stated reset
//            passing, a usage reading or a sign-in showing credit on an account the chat may use). Never an error.
//   network  the host has no network at all (its server link is down too): wait for an event that says it may be
//            back (the server link returning, any other turn getting an answer). No timer, no attempts.
//   outage   the provider is erroring (a 5xx, overloaded), or cannot be reached while the server link is up: wait, doubling, up to a cap, for as
//            long as it lasts. A turn that settles starts the wait afresh.
//   broken   anything else nothing named: a short wait, and `tries` tries in all, then the turn fails naming
//            the error. The agent process dying before it finishes a message counts the same way.

/** The classes a turn waits in for a connection or a provider; `credit` waits on accounts and is its own kind of wait. */
export type RetryClass = 'network' | 'outage' | 'broken';

export const RETRY_POLICY = {
  credit: { wait: 'event' },
  network: { wait: 'event' },
  outage: { wait: 'backoff', firstMs: 5_000, capMs: 5 * 60_000 },
  broken: { wait: 'backoff', firstMs: 2_000, capMs: 30_000, tries: 3 },
} as const;

/** How long to wait after the `attempt`th failure in a row (1 is the first) for a class that waits on a timer. */
export function backoffMs(cls: 'outage' | 'broken', attempt: number): number {
  const p = RETRY_POLICY[cls];
  return Math.min(p.firstMs * 2 ** Math.max(0, attempt - 1), p.capMs);
}
