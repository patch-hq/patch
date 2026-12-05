/** setTimeout's signed-32-bit ceiling (~24.8 days); a longer delay fires at once. */
export const MAX_TIMEOUT_MS = 2_147_483_000;

/** One pending timer per key. Setting a key replaces its timer, a fired timer removes itself before it runs, and no timer holds the process open. */
export class KeyedTimers<K = string> {
  private readonly timers = new Map<K, ReturnType<typeof setTimeout | typeof setInterval>>();
  private closed = false;

  /** `fn` runs when the deadline arrives, however far off: a delay past the ceiling is waited out in chunks. */
  set(key: K, ms: number, fn: () => void): void {
    this.clear(key);
    if (this.closed) return;
    const deadline = Date.now() + Math.max(0, ms);
    const arm = (): void => {
      const left = Math.max(0, deadline - Date.now());
      const timer = setTimeout(
        () => {
          if (left > MAX_TIMEOUT_MS) return arm();
          this.timers.delete(key);
          fn();
        },
        Math.min(left, MAX_TIMEOUT_MS),
      );
      timer.unref?.();
      this.timers.set(key, timer);
    };
    arm();
  }

  /** Repeat `fn` until cleared. A key that is already repeating is left alone. */
  every(key: K, ms: number, fn: () => void): void {
    if (this.closed || this.timers.has(key)) return;
    const timer = setInterval(fn, ms);
    timer.unref?.();
    this.timers.set(key, timer);
  }

  clear(key: K): void {
    const timer = this.timers.get(key);
    if (timer === undefined) return;
    clearTimeout(timer);
    this.timers.delete(key);
  }

  has(key: K): boolean {
    return this.timers.has(key);
  }

  keys(): K[] {
    return [...this.timers.keys()];
  }

  /** Clear every timer and refuse new ones. */
  dispose(): void {
    this.closed = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }
}
