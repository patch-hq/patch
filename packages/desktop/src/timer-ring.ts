// A ringing timer on the desktop (spec/16 § Timers and alarms). A hidden
// window's page timers are throttled, so a ring that has to be heard with the
// window hidden cannot be the page's beep: the main process raises it as a
// native notification with sound and a Stop action, and raises it again every
// few seconds while the timer keeps ringing. While the window is visible the
// page sounds its own alarm and this stays quiet, so one ring is never heard
// twice. Electron-free so it is unit-testable (same reason as toastSound.ts).

export interface RingingTimer {
  id: string;
  label: string;
  kind: 'timer' | 'alarm';
  state: 'running' | 'paused' | 'ringing';
}

export interface TimerRingerDeps {
  /** True while the main window is on screen (shown and not minimised). */
  windowVisible(): boolean;
  /** Raise the native notification for one ringing timer. */
  show(ring: { id: string; title: string; body: string }): void;
  /** Take a notification down once its timer stops ringing. */
  withdraw(id: string): void;
  /** How often a ringing timer is raised again while the window is hidden. */
  repeatMs: number;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

export const RING_REPEAT_MS = 10_000;

export function ringText(t: Pick<RingingTimer, 'label' | 'kind'>): { title: string; body: string } {
  return {
    title: t.kind === 'alarm' ? 'Alarm' : 'Timer',
    body: t.label !== '' ? `${t.label} is done` : 'Time is up',
  };
}

export class TimerRinger {
  private readonly ringing = new Map<string, RingingTimer>();
  private handle: unknown = null;

  constructor(private readonly deps: TimerRingerDeps) {}

  /** Every live timer, as the server sent it: ring the new ones, let go of the stopped ones. */
  update(timers: readonly RingingTimer[]): void {
    const now = new Map(timers.filter((t) => t.state === 'ringing').map((t) => [t.id, t]));
    for (const id of [...this.ringing.keys()]) {
      if (!now.has(id)) {
        this.ringing.delete(id);
        this.deps.withdraw(id);
      }
    }
    for (const [id, t] of now) {
      if (this.ringing.has(id)) continue;
      this.ringing.set(id, t);
      this.raise(t);
    }
    if (this.ringing.size > 0 && this.handle === null) {
      this.handle = this.deps.setInterval(() => this.tick(), this.deps.repeatMs);
    } else if (this.ringing.size === 0 && this.handle !== null) {
      this.deps.clearInterval(this.handle);
      this.handle = null;
    }
  }

  private tick(): void {
    for (const t of this.ringing.values()) this.raise(t);
  }

  private raise(t: RingingTimer): void {
    if (this.deps.windowVisible()) return;
    this.deps.show({ id: t.id, ...ringText(t) });
  }
}
