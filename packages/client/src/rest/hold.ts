import { createSignal } from '../connection/signal.js';
import { networkChanged, usePresenceStore } from '../stores/presenceStore.js';

/** Something doubts the link while the socket still reads connected (a request got no answer, the machine woke): it has to prove itself now. */
export const linkSuspect = createSignal<void>();
/** The link answered: the socket is alive. */
export const linkProven = createSignal<void>();

const unanswered = new WeakSet<object>();

/** Marks `e` as the failure of a request that got no HTTP answer: the fetch itself rejected, or a proxy answered in the server's place. */
export function noAnswer<E extends object>(e: E): E {
  unanswered.add(e);
  return e;
}

/** `message` as the error for the failure `e`, still marked as unanswered if `e` was: a loader that words its failure keeps it askable again. */
export function reworded(e: unknown, message: string): Error {
  const next = new Error(message);
  return isNotReached(e) ? noAnswer(next) : next;
}

/** True for an error `noAnswer` marked. */
export const isNotReached = (e: unknown): boolean => unanswered.has(e as object);

/**
 * Resolves 'up' when the socket next becomes connected, or, when `proving`, 'answered' if the open socket answers a
 * probe first; rejects with the signal's reason if it aborts first.
 */
function nextLinkVerdict(
  signal: AbortSignal | undefined,
  proving: boolean,
): Promise<'up' | 'answered'> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const settle = (finish: () => void): void => {
      offState();
      offProven();
      signal?.removeEventListener('abort', onAbort);
      finish();
    };
    const onAbort = (): void => settle(() => reject(signal!.reason));
    const offState = usePresenceStore.subscribe((state, before) => {
      if (state.connection === 'connected' && before.connection !== 'connected')
        settle(() => resolve('up'));
    });
    const offProven = proving
      ? linkProven.subscribe(() => settle(() => resolve('answered')))
      : () => undefined;
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Resolves at once when the socket is connected, else when it next is. */
export async function untilConnected(signal?: AbortSignal): Promise<void> {
  if (usePresenceStore.getState().connection !== 'connected') await nextLinkVerdict(signal, false);
}

/**
 * Runs `send`; a request that got no answer waits for the link's next return and runs again. When the socket still
 * reads connected the link is asked to prove itself, and if it does the request runs once more: what it was lost on
 * may have been the connection before this one, and the frame that proved the link may have left the server before
 * the link broke. Lost a second time on a link that proves itself, the server is there and not keeping up, so the
 * failure is the caller's: going on asking would only add load. Any answer, and any other error, is the caller's.
 */
export async function holdUntilReached<T>(
  send: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  let lostOnProvenLink = false;
  for (;;) {
    try {
      return await send();
    } catch (e) {
      if (!isNotReached(e)) throw e;
      console.warn('[patch] request got no answer, holding it:', (e as Error).message);
      const proving = usePresenceStore.getState().connection === 'connected';
      const verdict = nextLinkVerdict(signal, proving);
      if (proving) linkSuspect.emit();
      const proven = (await verdict) === 'answered';
      if (proven && lostOnProvenLink) throw e;
      lostOnProvenLink = proven;
    }
  }
}

/**
 * Says when the connection a read began on may be dead. `replaced`: the socket was replaced (the link came back
 * after a loss), which says nothing sure about the HTTP connection, so the read may only be sent again beside the
 * first. `rerouted`: the route changed, so the old connection is gone. A launch's first greeting replaces nothing.
 * Returns what stops the watch.
 */
export function watchConnection(on: { replaced(): void; rerouted(): void }): () => void {
  const replaceable = usePresenceStore.getState().everConnected;
  const stops = [
    networkChanged.subscribe(on.rerouted),
    usePresenceStore.subscribe((state, before) => {
      if (replaceable && state.connection === 'connected' && before.connection !== 'connected')
        on.replaced();
    }),
  ];
  return () => stops.forEach((stop) => stop());
}

/**
 * Runs `send`, and again in its place whenever the connection it began on may be dead: what was on that connection
 * may never be answered. Only for what does no harm sent twice.
 */
export async function againOnNewConnection<T>(
  send: (signal: AbortSignal) => Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  for (;;) {
    const moved = new AbortController();
    const cut = (): void => moved.abort();
    const stop = watchConnection({ replaced: cut, rerouted: cut });
    try {
      return await send(AbortSignal.any([signal, moved.signal]));
    } catch (e) {
      if (signal.aborted || !moved.signal.aborted) throw e;
    } finally {
      stop();
    }
  }
}
