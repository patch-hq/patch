// The device copy: the last good answer of something the server serves, kept on the device. It is read
// first, whatever the link is doing, and a refresh only ever replaces it with a newer good answer. A
// refresh that cannot be answered or is refused leaves the copy on screen and records the error beside
// it, so a reload never swaps content for an error or an empty state. Anything that can be serialised is
// a copy: lists, records, and served files (`fileCopy`).

import { createStore, useStore, type StoreApi, type UseBoundStore } from 'zustand';
import { platform } from '../platform.js';
import { isNotReached } from '../rest/hold.js';
import { usePresenceStore } from '../stores/presenceStore.js';

export interface Copy<T> {
  value: T | undefined;
  /** When the value was last answered by the server (ms); null before the first answer. */
  at: number | null;
  /** Why the latest refresh was refused, with the value still held; null once one succeeds. */
  error: string | null;
  /** When the ask now out began (ms); null when none is. */
  since: number | null;
}

export interface DeviceCopy<T> {
  readonly key: string;
  readonly use: UseBoundStore<StoreApi<Copy<T>>>;
  /** Asks the server, unless an ask is already out. Never rejects; the outcome is `error` or a newer `value`. */
  refresh(): Promise<void>;
  /** Replaces the ask that is out with a new one: the old one is cancelled and its answer, if it comes, writes nothing. */
  retry(): Promise<void>;
  /** A newer good answer that arrived another way (the socket's greeting). */
  set(value: T): void;
}

const PREFIX = 'copy/';
const store = (): ReturnType<typeof platform>['storage'] => {
  const p = platform();
  return p.copyStorage ?? p.storage;
};
const registry = new Map<string, { copy: DeviceCopy<never>; drop(): void }>();
/** The copies whose last ask got no answer; each asks again, once, when the link next returns, if a screen is still showing it. */
const unanswered = new Set<() => void>();
usePresenceStore.subscribe((state, before) => {
  if (state.connection !== 'connected' || before.connection === 'connected') return;
  const owing = [...unanswered];
  unanswered.clear();
  for (const again of owing) again();
});

function readStored<T>(key: string): { value: T; at: number } | undefined {
  const raw = store().getString(PREFIX + key);
  if (raw === undefined) return undefined;
  try {
    return JSON.parse(raw) as { value: T; at: number };
  } catch (e) {
    store().remove(PREFIX + key);
    console.error(`device copy ${key} unreadable and dropped: ${(e as Error).message}`);
    return undefined;
  }
}

/** What a load owns: the held value, the one ask that may be out, and when to ask again. `drop` ends it. */
export interface Load<T> extends Omit<DeviceCopy<T>, 'key'> {
  drop(): void;
}

/**
 * One load, whoever keeps it: one ask at a time, replaced by `retry` (the old answer writes nothing), asked
 * again once when the link returns if its last ask got no answer and something is still showing it.
 * `stored` is the value already held; `keep` is told each newer good answer.
 */
export function createLoad<T>(
  load: (signal: AbortSignal) => Promise<T>,
  stored?: { value: T; at: number },
  keep: (value: T, at: number) => void = () => undefined,
): Load<T> {
  const api = createStore<Copy<T>>(() => ({
    value: stored?.value,
    at: stored?.at ?? null,
    error: null,
    since: null,
  }));
  let listening = 0;
  const subscribe = api.subscribe;
  api.subscribe = (listener) => {
    listening++;
    const off = subscribe(listener);
    return () => {
      listening--;
      off();
    };
  };
  const use = Object.assign(
    <S>(select: (state: Copy<T>) => S = (state) => state as S) => useStore(api, select),
    api,
  ) as UseBoundStore<StoreApi<Copy<T>>>;
  const set = (value: T): void => {
    const at = Date.now();
    use.setState({ value, at, error: null });
    keep(value, at);
  };
  const again = (): void => void (listening > 0 && owner.refresh());
  let flight: AbortController | null = null;
  let running: Promise<void> | null = null;
  const start = (): Promise<void> => {
    const mine = new AbortController();
    flight = mine;
    unanswered.delete(again);
    use.setState({ since: Date.now() });
    const answer = new Promise<T>((resolve, reject) => {
      mine.signal.addEventListener('abort', () => reject(mine.signal.reason), { once: true });
      load(mine.signal).then(resolve, reject);
    });
    return (running = answer
      .then(
        (value) => flight === mine && set(value),
        (e: unknown) => {
          if (flight !== mine) return;
          use.setState({ error: (e as Error).message });
          if (isNotReached(e)) unanswered.add(again);
        },
      )
      .then(() => {
        if (flight !== mine) return;
        flight = running = null;
        use.setState({ since: null });
      }));
  };
  const owner: Load<T> = {
    use,
    set,
    refresh: () => running ?? start(),
    retry() {
      flight?.abort();
      return start();
    },
    drop() {
      flight?.abort();
      flight = running = null;
      unanswered.delete(again);
      use.setState({ value: undefined, at: null, error: null, since: null });
    },
  };
  return owner;
}

/** The copy for `key`, one per key however many places ask. `load` is the server's answer; `signal` ends when its ask is replaced or the account leaves. */
export function deviceCopy<T>(
  key: string,
  load: (signal: AbortSignal) => Promise<T>,
): DeviceCopy<T> {
  const known = registry.get(key);
  if (known) return known.copy as DeviceCopy<T>;
  const owner = createLoad(load, readStored<T>(key), (value, at) =>
    store().set(PREFIX + key, JSON.stringify({ value, at })),
  );
  const copy: DeviceCopy<T> = { key, ...owner };
  registry.set(key, { copy: copy as DeviceCopy<never>, drop: owner.drop });
  return copy;
}

/** Sign-out: every copy belongs to the signed-in account. */
export function clearDeviceCopies(): void {
  for (const { drop } of registry.values()) drop();
  for (const key of store().keys(PREFIX)) store().remove(key);
  registry.clear();
}
