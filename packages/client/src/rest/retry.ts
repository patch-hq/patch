/**
 * Retry a request that never got an HTTP response (fetch threw — a dropped or stale
 * connection, typically right after the app wakes). Any answer from the server, error or not,
 * is returned as is: only a transport failure retries, and only twice, so a real outage still
 * surfaces. For a call sent with no socket open, which has no link-back signal to wait for.
 */
export async function retryOnNetworkFailure<T>(
  run: () => Promise<T>,
  delaysMs: readonly number[] = [400, 1200],
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (e) {
      const delay = delaysMs[attempt];
      if (!(e instanceof TypeError) || delay === undefined) throw e;
      await new Promise((r) => setTimeout(r, delay));
    }
  }
}
