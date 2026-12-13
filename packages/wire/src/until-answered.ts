// A voice upload is never failed by the clock. While the server cannot be
// reached it waits for the link (whenReached) and runs again; a stall with the
// link up ends when the network layer says so. An unexplained server error
// (5xx) is tried JUST_BROKEN_TRIES times with backoff, then thrown. Any other
// answer (4xx: unreadable audio, empty clip) is permanent and thrown at once.

import { isNotReached, whenReached } from './not-reached.js';

export const JUST_BROKEN_TRIES = 3;
export const JUST_BROKEN_BACKOFF_MS = 2_000;

let waiting = false;
const listeners = new Set<() => void>();

/** True while an upload waits for the link, so a screen can say why. useSyncExternalStore-shaped. */
export const linkWait = {
  get: (): boolean => waiting,
  set(next: boolean): void {
    if (next === waiting) return;
    waiting = next;
    for (const l of listeners) l();
  },
  subscribe(l: () => void): () => void {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
};

export async function untilAnswered<T>(run: () => Promise<T>): Promise<T> {
  const attemptRun = async (): Promise<T> => {
    linkWait.set(false);
    try {
      return await run();
    } catch (e) {
      if (isNotReached(e)) linkWait.set(true);
      throw e;
    }
  };
  try {
    for (let attempt = 1; ; attempt++) {
      try {
        return await whenReached(attemptRun);
      } catch (e) {
        const status = (e as { status?: unknown }).status;
        const justBroken = typeof status === 'number' && status >= 500;
        if (!justBroken || attempt >= JUST_BROKEN_TRIES) throw e;
        await new Promise((r) => setTimeout(r, JUST_BROKEN_BACKOFF_MS * 2 ** (attempt - 1)));
      }
    }
  } finally {
    linkWait.set(false);
  }
}
