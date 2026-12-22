import { createSignal } from '../connection/signal.js';
import { usePresenceStore } from '../stores/presenceStore.js';

/** A request got no answer while the socket still reads connected: the link has to prove itself now. */
export const linkSuspect = createSignal<void>();

const NOT_REACHED =
  /network request failed|fetch failed|failed to fetch|load failed|network connection was lost|unknownhost|unable to resolve host|enotfound|eai_again|econnrefused|econnreset|etimedout|ehostunreach|enetunreach|connection refused|connection reset|software caused connection abort|\bssl\b|handshake|network is unreachable|internet connection appears to be offline/i;

const PROXY_GAP = new Set([502, 503, 504]);

const isPatchError = (body: unknown): boolean =>
  typeof body === 'object' &&
  body !== null &&
  typeof (body as { error?: unknown }).error === 'string';

/**
 * True when the request never reached the Patch server: no HTTP response (DNS, refused or reset, offline, TLS cut,
 * fetch's own TypeError), or a 502/503/504 that is a proxy's page rather than a Patch JSON error (a restart behind a proxy).
 */
export function isNotReached(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const { status, body } = e as { status?: unknown; body?: unknown };
  if (typeof status === 'number') return PROXY_GAP.has(status) && !isPatchError(body);
  const message = (e as { message?: unknown }).message;
  return typeof message === 'string' && NOT_REACHED.test(message);
}

/** Resolves when the socket next becomes connected; rejects with the signal's reason if it aborts first. */
function nextLinkUp(signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const onAbort = (): void => {
      unsubscribe();
      reject(signal!.reason);
    };
    const unsubscribe = usePresenceStore.subscribe((state, before) => {
      if (state.connection !== 'connected' || before.connection === 'connected') return;
      unsubscribe();
      signal?.removeEventListener('abort', onAbort);
      resolve();
    });
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Resolves at once when the socket is connected, else when it next is. */
export function untilConnected(signal?: AbortSignal): Promise<void> {
  return usePresenceStore.getState().connection === 'connected'
    ? Promise.resolve()
    : nextLinkUp(signal);
}

/** Runs `send`; a request that got no answer waits for the link's next return and runs again. Any answer, and any other error, is the caller's. */
export async function holdUntilReached<T>(
  send: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  for (;;) {
    try {
      return await send();
    } catch (e) {
      if (!isNotReached(e)) throw e;
      if (usePresenceStore.getState().connection === 'connected') linkSuspect.emit();
      await nextLinkUp(signal);
    }
  }
}
