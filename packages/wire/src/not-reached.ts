// A request that never got an HTTP response is not a failure: the phone has no
// working network for a moment (waking, changing network, coming to the
// foreground). It waits for the link to come back and runs again. An HTTP
// answer, whatever its status, is a real answer and is never classified here.

const NOT_REACHED =
  /network request failed|fetch failed|failed to fetch|load failed|network connection was lost|unknownhost|unable to resolve host|enotfound|eai_again|econnrefused|econnreset|etimedout|ehostunreach|enetunreach|connection refused|connection reset|software caused connection abort|\bssl\b|handshake|network is unreachable|internet connection appears to be offline/i;

/** True when the request produced no HTTP response (DNS, refused/reset, offline, TLS cut, fetch's own TypeError). */
export function isNotReached(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  // Anything carrying an HTTP status was answered.
  if (typeof (e as { status?: unknown }).status === 'number') return false;
  const message = (e as { message?: unknown }).message;
  return typeof message === 'string' && NOT_REACHED.test(message);
}

let waiting: Array<() => void> = [];

/** The link is back (the socket's greeting). Releases every request waiting for it. */
export function signalLinkBack(): void {
  const release = waiting;
  waiting = [];
  for (const r of release) r();
}

/** Run a load; if it is not reached, wait for the next link-back fact and run it again. Any other error is thrown. */
export async function whenReached<T>(run: () => Promise<T>): Promise<T> {
  for (;;) {
    try {
      return await run();
    } catch (e) {
      if (!isNotReached(e)) throw e;
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
  }
}
