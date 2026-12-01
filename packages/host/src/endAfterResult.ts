/**
 * How long the stream may keep talking after a turn's `result` before the turn
 * is treated as over. Claude Code closes the stream within milliseconds of the
 * result; a stream still open past this is its process winding down (shutdown
 * hooks, a lingering child), which must not keep a finished reply looking busy.
 */
export const RESULT_CLOSE_GRACE_MS = 500;

/**
 * Pass `source` through, but end it once `graceMs` passes after an item that
 * `isResult` with nothing further arriving. The source is closed in the
 * background (its own clean-up still runs); a source that ends by itself, or
 * keeps yielding inside the grace, is unchanged.
 */
export async function* endAfterResult<T>(
  source: AsyncIterable<T>,
  isResult: (item: T) => boolean,
  graceMs: number = RESULT_CLOSE_GRACE_MS,
): AsyncGenerator<T> {
  const it = source[Symbol.asyncIterator]();
  let ended = false;
  let sawResult = false;
  try {
    for (;;) {
      const pending = it.next();
      pending.catch(() => undefined);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const r = sawResult
        ? await Promise.race([
            pending,
            new Promise<'quiet'>((resolve) => {
              timer = setTimeout(() => resolve('quiet'), graceMs);
            }),
          ])
        : await pending;
      if (timer) clearTimeout(timer);
      if (r === 'quiet') return;
      if (r.done === true) {
        ended = true;
        return;
      }
      if (isResult(r.value)) sawResult = true;
      yield r.value;
    }
  } finally {
    if (!ended) void Promise.resolve(it.return?.()).catch(() => undefined);
  }
}
