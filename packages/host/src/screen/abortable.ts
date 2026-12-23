/** `p`, unless `signal` fires first: then the signal's reason. `p` is left to finish on its own. */
export function abortable<T>(signal: AbortSignal, p: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}
