// A voice upload is never failed by the clock. While the server cannot be
// reached it waits for the link (whenReached) and runs again; a stall with the
// link up ends when the network layer says so. An unexplained server error
// (5xx) is tried JUST_BROKEN_TRIES times with backoff, then thrown. Any other
// answer (4xx: unreadable audio, empty clip) is permanent and thrown at once.

import { whenReached } from '@patch/wire';

export const JUST_BROKEN_TRIES = 3;
export const JUST_BROKEN_BACKOFF_MS = 2_000;

export async function untilAnswered<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await whenReached(run);
    } catch (e) {
      const status = (e as { status?: unknown }).status;
      const justBroken = typeof status === 'number' && status >= 500;
      if (!justBroken || attempt >= JUST_BROKEN_TRIES) throw e;
      await new Promise((r) => setTimeout(r, JUST_BROKEN_BACKOFF_MS * 2 ** (attempt - 1)));
    }
  }
}
