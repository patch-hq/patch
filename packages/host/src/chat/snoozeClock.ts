/** The longest the clock sleeps: a timer counts monotonic time, which pauses while the host sleeps, so the wall clock is read again at least this often. */
const WALL_CLOCK_CHECK_MS = 30_000;

/** One timer for every timed snooze: it fires at the soonest wake and sets itself again for the next. */
export class SnoozeClock {
  private readonly wakes = new Map<string, number>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private armedFor = Infinity;
  private closed = false;

  constructor(
    private readonly now: () => number,
    private readonly onWake: (chatId: string) => void,
  ) {}

  set(chatId: string, at: number): void {
    this.wakes.set(chatId, at);
    if (this.timer === null || at < this.armedFor) this.arm();
  }

  clear(chatId: string): void {
    this.wakes.delete(chatId);
  }

  dispose(): void {
    this.closed = true;
    this.disarm();
    this.wakes.clear();
  }

  private arm(): void {
    this.disarm();
    if (this.closed || this.wakes.size === 0) return;
    let soonest = Infinity;
    for (const at of this.wakes.values()) soonest = Math.min(soonest, at);
    this.armedFor = soonest;
    this.timer = setTimeout(
      () => this.fire(),
      Math.min(Math.max(0, soonest - this.now()), WALL_CLOCK_CHECK_MS),
    );
    this.timer.unref?.();
  }

  private disarm(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.armedFor = Infinity;
  }

  private fire(): void {
    this.timer = null;
    try {
      const now = this.now();
      for (const [chatId, at] of [...this.wakes]) {
        if (at > now) continue;
        this.wakes.delete(chatId);
        this.onWake(chatId);
      }
    } finally {
      this.arm();
    }
  }
}
