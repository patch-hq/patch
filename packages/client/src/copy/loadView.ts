import { useEffect, useRef, useState } from 'react';
import { useLinkDown } from '../lib/link.js';
import { useNow } from '../lib/useNow.js';
import type { DeviceCopy } from './deviceCopy.js';

/** How long a screen with nothing to show says "loading" before it says "Still loading". */
export const SLOW_MS = 8000;

/** What a screen says while it has nothing and the link is down: it fills in by itself when the link is back. */
export const LOAD_WAITING_WORDS = "Opens when you're back online";

export type LoadView = 'shown' | 'loading' | 'slow' | 'waiting' | 'failed';

export interface LoadFacts {
  hasValue: boolean;
  /** An ask is out. */
  pending: boolean;
  error: string | null;
  /** The link is down: nothing asked now can be answered, whatever it last said. */
  linkDown?: boolean;
}

/** What a screen draws for a load: a value is always shown, then a down link, and otherwise the state of the ask. */
export function loadView(facts: LoadFacts & { slow: boolean }): LoadView {
  if (facts.hasValue) return 'shown';
  if (facts.linkDown) return 'waiting';
  if (facts.pending) return facts.slow ? 'slow' : 'loading';
  return facts.error === null ? 'loading' : 'failed';
}

/** The words for a wait that has no value yet: the link first, then slow, else `loading` (the screen's own, e.g. "Loading tasks…"). */
export const waitWords = (view: LoadView, loading = 'Loading…'): string =>
  view === 'waiting' ? LOAD_WAITING_WORDS : view === 'slow' ? 'Still loading' : loading;

/** `waitWords` for a wait that only ever loads, waits or drags on, such as a list the server pushes. */
export function usePushWait(loading = 'Loading…'): string {
  return waitWords(useLoadView({ hasValue: false, pending: true, error: null }), loading);
}

const ORDER: readonly LoadView[] = ['shown', 'loading', 'slow', 'failed', 'waiting'];

/** What a screen draws for several loads it needs together: the one least ready, a waiting link above all. */
export const combineViews = (...views: LoadView[]): LoadView =>
  views.reduce((a, b) => (ORDER.indexOf(b) > ORDER.indexOf(a) ? b : a), 'shown');

/** `loadView` counted from `since`, when the ask now out began; for an owner that cannot say, from the first render that saw it pending. */
export function useLoadView(facts: LoadFacts & { since?: number | null }): LoadView {
  const linkDown = useLinkDown();
  const began = useRef<number | null>(null);
  began.current = facts.pending ? (facts.since ?? began.current ?? Date.now()) : null;
  const now = useNow(facts.pending, 1000, (began.current ?? 0) + SLOW_MS);
  return loadView({
    ...facts,
    linkDown,
    slow: began.current !== null && now - began.current >= SLOW_MS,
  });
}

/**
 * `useLoadView` with its Retry: `ask` starts a new ask in place of the one that is out, and the new ask's first
 * seconds are loading again, so a Retry pressed on a stuck load is seen to do something.
 */
export function useRetryView(
  facts: LoadFacts,
  ask: () => unknown,
): { view: LoadView; retry(): void } {
  const [since, setSince] = useState<number | null>(null);
  useEffect(() => {
    if (!facts.pending) setSince(null);
  }, [facts.pending]);
  const view = useLoadView({ ...facts, since });
  return {
    view,
    retry() {
      setSince(Date.now());
      ask();
    },
  };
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
