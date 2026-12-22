// Everything the dispatcher waits on by the clock, behind one timer: due times
// kept soonest first, each under a key so that setting a key again moves it and
// clearing it cancels it.

/** `setTimeout` takes at most 2^31-1 ms; a later deadline waits in hops. */
const MAX_DELAY_MS = 2 ** 31 - 1;

interface Entry {
  key: string;
  at: number;
}

export class Deadlines {
  private readonly at = new Map<string, number>();
  private entries: Entry[] = [];
  private timer: NodeJS.Timeout | null = null;
  private armedFor = Number.POSITIVE_INFINITY;

  constructor(
    private readonly nowMs: () => number,
    private readonly onDue: (key: string) => void,
  ) {}

  /** Moves `key` to `at`, or adds it. */
  set(key: string, at: number): void {
    if (this.at.get(key) === at) return;
    this.clear(key);
    this.at.set(key, at);
    this.entries.splice(this.after(at, true), 0, { key, at });
    this.arm();
  }

  clear(key: string): void {
    const at = this.at.get(key);
    if (at === undefined) return;
    this.at.delete(key);
    // A key already taken off for this very tick is no longer listed.
    for (let i = this.after(at, false); this.entries[i]?.at === at; i += 1) {
      if (this.entries[i]?.key === key) return void this.entries.splice(i, 1);
    }
  }

  has(key: string): boolean {
    return this.at.has(key);
  }

  close(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.armedFor = Number.POSITIVE_INFINITY;
    this.at.clear();
    this.entries = [];
  }

  /** The index of the first entry due after `at` (`past`), or at it. */
  private after(at: number, past: boolean): number {
    let [lo, hi] = [0, this.entries.length];
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const due = (this.entries[mid] as Entry).at;
      if (past ? due <= at : due < at) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  private fire(): void {
    this.timer = null;
    // The timer going off is what makes its deadline due, whatever the clock the owner reads says.
    const now = Math.max(this.nowMs(), this.armedFor);
    this.armedFor = Number.POSITIVE_INFINITY;
    for (const { key, at } of this.entries.splice(0, this.after(now, true))) {
      // One due a moment ago may have been cleared or moved by what ran before it.
      if (this.at.get(key) !== at) continue;
      this.at.delete(key);
      this.onDue(key);
    }
    this.arm();
  }

  private arm(): void {
    const head = this.entries[0];
    if (head === undefined || (this.timer && head.at >= this.armedFor)) return;
    if (this.timer) clearTimeout(this.timer);
    const delay = Math.min(MAX_DELAY_MS, Math.max(0, head.at - this.nowMs()));
    this.armedFor = this.nowMs() + delay;
    this.timer = setTimeout(() => this.fire(), delay);
    this.timer.unref?.();
  }
}
