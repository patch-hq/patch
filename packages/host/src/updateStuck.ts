// Tells the user when a host's update has been held or failing for a while
// (spec/02 § A stuck update is said out loud). The host starts a clock when the
// update is first held by a call or its install first fails, and calls it stuck
// once the clock passes `UPDATE_STUCK_AFTER_MS`. Ending the cause (the call
// ends, the update lands) puts the clock out and the host reports no longer
// stuck. Nothing here retries or forces an update.

import { UPDATE_STUCK_AFTER_MS, type HostUpdateStuck } from '@patch/wire';

export type StuckReason = HostUpdateStuck['reason'];

export interface UpdateStuckTrackerOpts {
  /** Called when something became stuck or stopped being stuck. */
  onChange: () => void;
  afterMs?: number;
  now?: () => number;
}

/** The install error as a surface shows it: one short line. */
export function installErrorText(message: string): string {
  if (/ENOSPC|No space left/i.test(message)) return 'this computer is out of disk space';
  const flat = message.replace(/\s+/g, ' ').trim();
  return flat.length > 200 ? `${flat.slice(0, 199)}…` : flat;
}

export class UpdateStuckTracker {
  private readonly afterMs: number;
  private readonly now: () => number;
  private readonly open = new Map<
    StuckReason,
    { since: number; error?: string; timer: ReturnType<typeof setTimeout> }
  >();

  constructor(private readonly opts: UpdateStuckTrackerOpts) {
    this.afterMs = opts.afterMs ?? UPDATE_STUCK_AFTER_MS;
    this.now = opts.now ?? Date.now;
  }

  /** The update is held (`call`) or its install has failed (`install`). Repeating it keeps the original clock. */
  begin(reason: StuckReason, error?: string): void {
    const existing = this.open.get(reason);
    if (existing) {
      const changed = existing.error !== error;
      if (error === undefined) delete existing.error;
      else existing.error = error;
      if (changed && this.stuck(reason)) this.opts.onChange();
      return;
    }
    const since = this.now();
    const timer = setTimeout(() => this.opts.onChange(), this.afterMs);
    timer.unref?.();
    this.open.set(reason, { since, ...(error !== undefined ? { error } : {}), timer });
  }

  /** The cause is gone. */
  end(reason: StuckReason): void {
    const existing = this.open.get(reason);
    if (!existing) return;
    clearTimeout(existing.timer);
    const wasStuck = this.stuck(reason);
    this.open.delete(reason);
    if (wasStuck) this.opts.onChange();
  }

  private stuck(reason: StuckReason): boolean {
    const o = this.open.get(reason);
    return o !== undefined && this.now() - o.since >= this.afterMs;
  }

  /** What to report: the longest-standing cause that has passed the threshold, or nothing. */
  current(latestVersion: string | undefined): HostUpdateStuck | undefined {
    const stuck = [...this.open.entries()]
      .filter(([reason]) => this.stuck(reason))
      .sort((a, b) => a[1].since - b[1].since)[0];
    if (!stuck) return undefined;
    const [reason, o] = stuck;
    return {
      reason,
      since: o.since,
      ...(latestVersion !== undefined ? { latestVersion } : {}),
      ...(o.error !== undefined ? { error: o.error } : {}),
    };
  }
}
