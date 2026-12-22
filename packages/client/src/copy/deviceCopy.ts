// The device copy: the last good answer of something the server serves, kept on the device. It is read
// first, whatever the link is doing, and a refresh only ever replaces it with a newer good answer. A
// refresh that cannot be answered or is refused leaves the copy on screen and records the error beside
// it, so a reload never swaps content for an error or an empty state. Anything that can be serialised is
// a copy: lists, records, and served files (`fileCopy`).

import { create, type StoreApi, type UseBoundStore } from 'zustand';
import { platform } from '../platform.js';

export interface Copy<T> {
  value: T | undefined;
  /** When the value was last answered by the server (ms); null before the first answer. */
  at: number | null;
  /** Why the latest refresh was refused, with the value still held; null once one succeeds. */
  error: string | null;
  refreshing: boolean;
}

export interface DeviceCopy<T> {
  readonly key: string;
  readonly use: UseBoundStore<StoreApi<Copy<T>>>;
  /** Asks the server again. Never rejects; the outcome is `error` or a newer `value`. */
  refresh(): Promise<void>;
  /** A newer good answer that arrived another way (the socket's greeting). */
  set(value: T): void;
}

const PREFIX = 'copy/';
const store = (): ReturnType<typeof platform>['storage'] => {
  const p = platform();
  return p.copyStorage ?? p.storage;
};
const registry = new Map<string, DeviceCopy<never>>();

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

/** The copy for `key`, one per key however many places ask. `load` is the server's answer. */
export function deviceCopy<T>(key: string, load: () => Promise<T>): DeviceCopy<T> {
  const known = registry.get(key);
  if (known) return known as DeviceCopy<T>;
  const stored = readStored<T>(key);
  const use = create<Copy<T>>(() => ({
    value: stored?.value,
    at: stored?.at ?? null,
    error: null,
    refreshing: false,
  }));
  const keep = (value: T): void => {
    const at = Date.now();
    use.setState({ value, at, error: null });
    store().set(PREFIX + key, JSON.stringify({ value, at }));
  };
  let running: Promise<void> | null = null;
  const copy: DeviceCopy<T> = {
    key,
    use,
    set: keep,
    refresh: () =>
      (running ??= (async () => {
        use.setState({ refreshing: true });
        try {
          keep(await load());
        } catch (e) {
          use.setState({ error: (e as Error).message });
        } finally {
          use.setState({ refreshing: false });
          running = null;
        }
      })()),
  };
  registry.set(key, copy as DeviceCopy<never>);
  return copy;
}

/** Sign-out: every copy belongs to the signed-in account. */
export function clearDeviceCopies(): void {
  for (const key of store().keys(PREFIX)) store().remove(key);
  for (const copy of registry.values())
    copy.use.setState({ value: undefined, at: null, error: null });
  registry.clear();
}
