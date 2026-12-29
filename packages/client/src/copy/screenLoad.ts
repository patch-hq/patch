import { useEffect, useMemo, useRef } from 'react';
import { createLoad } from './deviceCopy.js';
import { useLoadView, type LoadView } from './loadView.js';

/**
 * A screen's own load: asked when the screen opens (and again for a new `key`), dropped when it leaves,
 * held nowhere else. For a screen whose answer is not kept on the device; `deviceCopy` is for one that is.
 * A null `key` asks nothing. The view is `loadView`'s, so the screen has no loading or error state of its own.
 */
export function useScreenLoad<T>(
  key: string | null,
  load: (signal: AbortSignal) => Promise<T>,
): {
  value: T | undefined;
  view: LoadView;
  error: string | null;
  /** Ask again, joining an ask already under way: a poll never cuts a slow answer short. */
  refresh(): Promise<void>;
  /** Start over, dropping an ask already under way. */
  retry(): Promise<void>;
} {
  const latest = useRef(load);
  latest.current = load;
  const owner = useMemo(
    () => createLoad<T>((signal) => latest.current(signal)),
    // a new key is a new load
    [key],
  );
  useEffect(() => {
    if (key === null) return;
    void owner.refresh();
    return owner.drop;
  }, [owner, key]);
  const { value, error, since } = owner.use();
  const view = useLoadView({
    hasValue: value !== undefined,
    pending: since !== null,
    error,
    since,
  });
  return { value, view, error, refresh: owner.refresh, retry: owner.retry };
}
