import { useSyncExternalStore } from 'react';

const TICK_MS = 1000;

const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
let current = Date.now();

function refresh(): void {
  current = Date.now();
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    current = Date.now();
    timer = setInterval(refresh, TICK_MS);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) clearInterval(timer);
  };
}

// While nobody is subscribed nothing refreshes `current`, so a value older than
// a tick is stale and is re-read.
function snapshot(): number {
  if (listeners.size === 0 && Date.now() - current >= TICK_MS) current = Date.now();
  return current;
}

/** The current time, re-read once a second for as long as any component is using it. */
export function useNow(): number {
  return useSyncExternalStore(subscribe, snapshot);
}
