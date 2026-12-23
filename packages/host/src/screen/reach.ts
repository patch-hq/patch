// What the computer can do right now, and the wait for the person at it to allow what the system
// still needs (spec/02 § Screen control — Permissions, First use).

import type { ScreenBlocked } from '@patch/wire';
import type { Logger } from 'pino';
import { abortable } from './abortable.js';
import {
  ScreenBlockedError,
  ScreenUnavailableError,
  type ScreenDriver,
  type ScreenProbe,
} from './driver.js';

/** How long a probe answer is reused. */
const PROBE_TTL_MS = 3_000;
/** How long a tool call waits for someone at the computer to grant a system permission. */
export const PERMISSION_WAIT_MS = 10 * 60_000;
/** How often the system is asked again while waiting for that grant. */
const PERMISSION_POLL_MS = 2_000;

export interface ReachDeps {
  driver: ScreenDriver;
  logger: Logger;
  now: () => number;
  /** Tests shorten the wait for a system permission. */
  permissionWaitMs?: number;
  permissionPollMs?: number;
}

export interface NeedContext {
  /** Tells the session what the call waits on; undefined once it is done waiting. */
  waiting: (blocked: ScreenBlocked | undefined) => void;
  signal: AbortSignal;
  /** Nothing else is using the helper, so it may be restarted. */
  alone: () => boolean;
}

export class ScreenReach {
  private cache: { at: number; value: Promise<ScreenProbe> } | undefined;

  constructor(private readonly deps: ReachDeps) {}

  probe(): Promise<ScreenProbe> {
    const at = this.deps.now();
    if (this.cache && at - this.cache.at < PROBE_TTL_MS) return this.cache.value;
    const value = this.deps.driver.probe();
    this.cache = { at, value };
    value.catch(() => {
      if (this.cache?.value === value) this.cache = undefined;
    });
    return value;
  }

  /** The next probe asks the driver afresh. */
  invalidate(): void {
    this.cache = undefined;
  }

  /**
   * What a tool needs of the computer; fails with the reason when it is not there. A system
   * permission someone at the computer can grant is asked for with the system's own prompt, and
   * the call waits for it (up to PERMISSION_WAIT_MS), so the agent carries on once it is given.
   */
  async need(level: 'controls' | 'full', ctx: NeedContext): Promise<void> {
    const until = this.deps.now() + (this.deps.permissionWaitMs ?? PERMISSION_WAIT_MS);
    let asked: ScreenBlocked['permission'] | undefined;
    try {
      for (;;) {
        ctx.signal.throwIfAborted();
        const p = await this.probe();
        // The Wayland portal asks the person when input or a screenshot first needs it: let it.
        if (p.reach === 'controls' && p.blocked?.permission === 'portal') return;
        const short = p.reach === 'none' || (level === 'full' && p.reach !== 'full');
        if (!short || !p.blocked?.canOpenSettings) return this.reachOrThrow(p, level);
        if (this.deps.now() >= until) throw new ScreenBlockedError(p.blocked);
        if (asked !== p.blocked.permission) {
          asked = p.blocked.permission;
          ctx.waiting(p.blocked);
          await abortable(ctx.signal, this.deps.driver.requestPermission(asked));
          this.deps.logger.info({ permission: asked }, 'asked the system for a screen permission');
        }
        await abortable(ctx.signal, pause(this.deps.permissionPollMs ?? PERMISSION_POLL_MS));
        // A Screen Recording grant reaches only a freshly started helper; restart it when
        // nothing else is using it.
        if (asked === 'screen-recording' && ctx.alone()) this.deps.driver.forget();
        this.invalidate();
      }
    } finally {
      ctx.waiting(undefined);
    }
  }

  private reachOrThrow(p: ScreenProbe, level: 'controls' | 'full'): void {
    if (p.reach === 'none' || (level === 'full' && p.reach !== 'full')) {
      if (p.blocked) throw new ScreenBlockedError(p.blocked);
      throw new ScreenUnavailableError(
        level === 'full' && p.reach === 'controls'
          ? `This needs a display, and there is none to capture: ${p.reason ?? 'no display'}. Use patch_screen_look and patch_screen_act instead — they work without one.`
          : `There is no desktop session on this computer${p.reason ? ` (${p.reason})` : ''}, so there is nothing to look at or control.`,
      );
    }
  }
}

const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms).unref());
