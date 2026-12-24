import { useRef } from 'react';
import { useNow } from '../lib/useNow.js';
import type { DeviceCopy } from './deviceCopy.js';

/** How long a screen with nothing to show says "loading" before it says "Still loading". */
export const SLOW_MS = 8000;

export type LoadView = 'shown' | 'loading' | 'slow' | 'failed';

export interface LoadFacts {
  hasValue: boolean;
  /** An ask is out. */
  pending: boolean;
  error: string | null;
}

/** What a screen draws for a load: a value is always shown, and otherwise the state of the ask. */
export function loadView(facts: LoadFacts & { slow: boolean }): LoadView {
  if (facts.hasValue) return 'shown';
  if (facts.pending) return facts.slow ? 'slow' : 'loading';
  return facts.error === null ? 'loading' : 'failed';
}

/** `loadView` for an owner that cannot say when its ask began: it counts from the first render that saw it pending. */
export function useLoadView(facts: LoadFacts & { since?: number | null }): LoadView {
  const began = useRef<number | null>(null);
  began.current = facts.pending ? (began.current ?? facts.since ?? Date.now()) : null;
  const now = useNow(facts.pending, 1000, (began.current ?? 0) + SLOW_MS);
  return loadView({ ...facts, slow: began.current !== null && now - began.current >= SLOW_MS });
}

/** A device copy as a screen reads it. */
export function useLoad<T>(copy: DeviceCopy<T>): {
  value: T | undefined;
  view: LoadView;
  error: string | null;
  retry(): Promise<void>;
} {
  const { value, error, since } = copy.use();
  const view = useLoadView({
    hasValue: value !== undefined,
    pending: since !== null,
    error,
    since,
  });
  return { value, view, error, retry: copy.retry };
}
