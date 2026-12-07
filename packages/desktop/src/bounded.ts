// Quitting waits for the servers it started to stop. A stop that never answers
// must not hold the quit for ever, so each is given a limit; hitting it is logged.

export const QUIT_STOP_LIMIT_MS = 5000;

export async function boundedStop(
  what: string,
  stop: () => Promise<unknown>,
  limitMs: number = QUIT_STOP_LIMIT_MS,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<'limit'>((resolve) => {
    timer = setTimeout(() => resolve('limit'), limitMs);
  });
  try {
    const outcome = await Promise.race([stop().then(() => 'stopped' as const), limit]);
    if (outcome === 'limit') {
      console.error(`[patch] quit: ${what} did not stop within ${limitMs}ms; quitting anyway`);
    }
  } catch (err) {
    console.error(`[patch] quit: stopping ${what} failed`, err);
  } finally {
    clearTimeout(timer);
  }
}
