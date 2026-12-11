import { useEffect, useReducer, useRef } from 'react';
import {
  IDLE_CONFIRM,
  pendingConfirmReduce,
  type PendingConfirm,
  type PendingConfirmEvent,
} from '@patch/wire/pending-confirm';

/**
 * A choice waiting on the host (see @patch/wire/pending-confirm). Owns the one
 * timer: `settled` says whether the host's own state now agrees with the
 * pending value, and `onFail` runs once if the host stays silent. Anything
 * else that proves the host heard calls `observed`.
 */
export function usePendingConfirm<T>({
  settled,
  timeoutMs,
  onFail,
}: {
  settled(value: T): boolean;
  timeoutMs: number;
  onFail?(value: T): void;
}) {
  const [state, dispatch] = useReducer(
    (s: PendingConfirm<T>, e: PendingConfirmEvent<T>) => pendingConfirmReduce(s, e),
    IDLE_CONFIRM as PendingConfirm<T>,
  );
  const onFailRef = useRef(onFail);
  onFailRef.current = onFail;
  const agrees = state.status === 'pending' && settled(state.value);
  useEffect(() => {
    if (agrees) dispatch({ type: 'observed' });
  }, [agrees]);
  useEffect(() => {
    if (state.status !== 'pending') return;
    const t = setTimeout(() => dispatch({ type: 'expire' }), timeoutMs);
    return () => clearTimeout(t);
  }, [state, timeoutMs]);
  useEffect(() => {
    if (state.status === 'failed') onFailRef.current?.(state.value);
  }, [state]);
  return {
    pending: state.status === 'pending',
    /** What the control should read: the value being waited on, else the host's own. */
    shown: (current: T): T => (state.status === 'pending' ? state.value : current),
    request: (value: T): void => dispatch({ type: 'request', value }),
    /** The host said so by an event, not by a state `settled` can read. */
    observed: (): void => dispatch({ type: 'observed' }),
    clear: (): void => dispatch({ type: 'clear' }),
  };
}
