import { useEffect, useRef, useState } from 'react';

/** How long an info or ok toast stays up. Errors stay until dismissed. */
export const TOAST_TTL_MS = 4000;
/** Toasts shown at once; older ones wait behind them. */
export const TOAST_STACK_MAX = 3;

/**
 * A toast's lifetime. An error persists; the others dismiss themselves after `TOAST_TTL_MS`, the
 * clock stopping while the person holds the toast (hover, focus, a finger) and resuming with
 * what was left.
 */
export function useToastClock<Id>(
  toast: { id: Id; level: 'error' | 'info' | 'ok' },
  dismiss: (id: Id) => void,
): { hold(held: boolean): void } {
  const [held, hold] = useState(false);
  const left = useRef(TOAST_TTL_MS);
  const startedAt = useRef(0);
  const transient = toast.level !== 'error';
  useEffect(() => {
    if (!transient || held) return;
    startedAt.current = Date.now();
    const t = setTimeout(() => dismiss(toast.id), left.current);
    return () => {
      clearTimeout(t);
      left.current = Math.max(0, left.current - (Date.now() - startedAt.current));
    };
  }, [transient, held, dismiss, toast.id]);
  return { hold };
}

/** The one button a toast shows: its named action, else Retry when it carries a retry. */
export function toastAction(toast: {
  action?: { label: string; run: () => void } | null | undefined;
  retry?: (() => void) | null | undefined;
}): { label: string; run: () => void } | null {
  if (toast.action) return toast.action;
  return toast.retry ? { label: 'Retry', run: toast.retry } : null;
}
