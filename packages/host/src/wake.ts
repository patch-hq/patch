// Durable self-wake scheduler (spec/02-host.md § Self-wake).
//
// A self-wake is a chat asking the host to re-invoke ITSELF after a delay —
// "in 10 minutes, deliver this message back to me as a new turn". Distinct from
// the job system (which fires an external schedule into a usually-new chat):
// a wake is self-targeted, adaptive (the agent picks the next interval each
// tick), looping, and self-terminating (the agent stops re-arming when done).
//
// The host owns the timer; the agent declares intent via `patch_wake_me` and
// ENDS its turn (no blocking wait — that would die on a host restart). The
// wake persists to disk, so it survives restarts: on boot the host re-arms
// future wakes and fires overdue ones once (the agent's own clock-check decides
// whether a late wake is still relevant). This is the durability `CronCreate`
// can't give us — Claude Code's in-session crons die with the SDK turn (the
// host runs no resident Claude process between turns).
//
// A record's optional `every` (ms) makes it a LOOP instead of a one-shot: on
// fire the host recomputes `fireAt = now + every` and re-persists instead of
// clearing, so the cadence is mechanically guaranteed by the host rather than
// depending on the agent choosing to re-arm on every single tick (`patch_loop`,
// spec/02 § Self-wake). A plain one-shot `patch_wake_me` record has no `every`
// and keeps the original clear-on-fire behaviour.
//
// A loop's interval counts from the END of a turn, not from the tick that
// happened to come due. When a loop fires while the chat is already busy (its
// own just-started delivery, or an unrelated turn), the tick is absorbed, not
// queued: the record is marked `waiting` and left unarmed, and
// `WakeScheduler.onTurnEnd` — called by the host once the chat's pump
// actually empties — is what arms the next `fireAt = now + every`, measured
// from that moment. `waiting` is persisted, so a host that restarts
// mid-turn still re-arms (boot treats a loop found `waiting` as a turn that
// has, from the new process's point of view, ended).

import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from 'pino';
import { parseDelayMs } from '@patch/wire';
import { z } from 'zod';
import { prefixKeepingCommandFirst } from './leadCommand.js';

/** A pending self-wake, persisted at `<chatDir>/wake.json`. */
export const WakeRecord = z
  .object({
    chatId: z.string().min(1),
    message: z.string().min(1),
    /** Absolute fire time (ms epoch). */
    fireAt: z.number().int(),
    /** Optional validity cutoff (ms epoch): drop the wake if it fires past this. */
    notAfter: z.number().int().optional(),
    createdAt: z.number().int(),
    /**
     * Recurring interval (ms). When set, firing this record does NOT clear
     * it — the host recomputes `fireAt = now + every` and re-persists
     * atomically instead, mechanically re-arming the loop forever (or until
     * `cancel()`/`notAfter`) without depending on the agent (or anything
     * else) calling back in on every tick. Absent means the classic one-shot
     * wake: fire once, clear (spec/02 § Self-wake, "One-shot + loop").
     */
    every: z.number().int().positive().optional(),
    /**
     * Set when a loop's tick came due while the chat was busy (its own
     * about-to-start turn, or an unrelated one already running) and was
     * absorbed rather than delivered/enqueued. `fireAt` is stale while this
     * is true — the host arms a fresh one (`onTurnEnd`, or on boot) once it
     * knows the turn has actually ended. On a one-shot it means the wake is
     * held until the running turn ends, then delivered once.
     */
    waiting: z.boolean().optional(),
    /** Whether the wake is part of the chat's goal, so the goal is not judged while it is pending. Absent on records from before the flag: they read as owned. */
    ownedByGoal: z.boolean().optional(),
  })
  .strict();
export type WakeRecord = z.infer<typeof WakeRecord>;

export interface WakeSchedulerDeps {
  /** Deliver the (prefixed) wake message into the chat as a new turn. */
  deliver(chatId: string, message: string): void | Promise<void>;
  /** The chat's on-disk dir (where wake.json lives) — typically the meta dir. */
  dirForChat(chatId: string): string;
  /** Every chatId known on disk — scanned on boot to re-arm persisted wakes. */
  allChatIds(): string[];
  /** A wake was written for this chat: it now has work the host must find at start. */
  onPersisted?(chatId: string): void;
  /** Whether the chat's pump is currently occupied by a running turn. */
  isBusy(chatId: string): boolean;
  /**
   * Whether the chat is parked on a usage limit. A wake delivered into it
   * would only queue behind the refused turn, so the wake is held and
   * retried instead (see `fire`).
   */
  isLimited(chatId: string): boolean;
  now(): number;
  logger: Logger;
  /** Injectable timers (tests drive them deterministically). */
  setTimer?(cb: () => void, ms: number): ReturnType<typeof setTimeout>;
  clearTimer?(t: ReturnType<typeof setTimeout>): void;
}

const WAKE_FILE = 'wake.json';
/** Metadata tag on the delivered turn — like `[voice • …]`, data not directive
 *  (principles.md § No system-prompt injection). The agent's CLAUDE.md decides
 *  what to do with it. */
export const WAKE_PREFIX = '[wake]';
/** setTimeout's signed-32-bit ms ceiling (~24.8 days). Longer delays re-arm. */
const MAX_TIMEOUT_MS = 2_147_483_000;
/** How often a wake held back by a usage limit looks again. In-memory check only. */
export const LIMITED_RETRY_MS = 60_000;

export class WakeScheduler {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly setTimer: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
  private readonly clearTimer: (t: ReturnType<typeof setTimeout>) => void;

  constructor(private readonly deps: WakeSchedulerDeps) {
    this.setTimer = deps.setTimer ?? ((cb, ms) => setTimeout(cb, ms));
    this.clearTimer = deps.clearTimer ?? ((t) => clearTimeout(t));
  }

  private filePath(chatId: string): string {
    return join(this.deps.dirForChat(chatId), WAKE_FILE);
  }

  /**
   * Schedule (or REPLACE) the pending self-wake for a chat. One pending wake per
   * chat — re-calling overwrites, which is exactly the loop: each tick the agent
   * re-arms the next one. Persisted (atomic write) before arming.
   */
  schedule(rec: WakeRecord): void {
    this.disarm(rec.chatId);
    this.persist(rec);
    this.arm(rec);
  }

  /** Atomic tmp-write + rename — the one place wake.json is ever written. */
  private persist(rec: WakeRecord): void {
    const dir = this.deps.dirForChat(rec.chatId);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const path = this.filePath(rec.chatId);
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, JSON.stringify(rec), 'utf8');
    renameSync(tmp, path); // atomic — a crash mid-write can't corrupt wake.json
    this.deps.onPersisted?.(rec.chatId);
  }

  /** Cancel the pending self-wake (disarm + remove the file). Returns whether one existed. */
  cancel(chatId: string): boolean {
    const had = this.timers.has(chatId) || existsSync(this.filePath(chatId));
    this.disarm(chatId);
    rmSync(this.filePath(chatId), { force: true });
    // A cancelled loop must never be a silent disappearance: say that it
    // happened and who asked (the stack names the caller).
    if (had) {
      this.deps.logger.info(
        { chatId, caller: new Error('wake cancel').stack?.split('\n').slice(2, 5).join(' | ') },
        'wake: cancelled',
      );
    }
    return had;
  }

  /** The pending wake for a chat, or null. */
  peek(chatId: string): WakeRecord | null {
    return this.read(chatId);
  }

  private disarm(chatId: string): void {
    const t = this.timers.get(chatId);
    if (t !== undefined) {
      this.clearTimer(t);
      this.timers.delete(chatId);
    }
  }

  private arm(rec: WakeRecord): void {
    // Never leave an earlier timer orphaned in the slot: it would still fire
    // and deliver whatever record is on disk by then.
    this.disarm(rec.chatId);
    const delay = Math.max(0, rec.fireAt - this.deps.now());
    if (delay > MAX_TIMEOUT_MS) {
      // Long horizon: re-arm in chunks so the 32-bit setTimeout cap can't overflow.
      const t = this.setTimer(() => this.arm(rec), MAX_TIMEOUT_MS);
      this.timers.set(rec.chatId, t);
      return;
    }
    const t = this.setTimer(() => {
      this.fireLogged(rec.chatId, rec.fireAt);
    }, delay);
    this.timers.set(rec.chatId, t);
  }

  /**
   * Fire from a timer or a callback nobody awaits. A wake that cannot be
   * written or delivered (EACCES, a full disk) is that wake's failure, logged;
   * left as an unhandled rejection it exited the host and every chat on it.
   */
  private fireLogged(chatId: string, armedFor?: number): void {
    this.fire(chatId, armedFor).catch((err: unknown) => {
      this.deps.logger.error({ chatId, err }, 'wake: firing failed');
    });
  }

  /**
   * The machine has just woken. A timer's clock stops while macOS sleeps, so
   * each armed wake would go off late by however long the lid was shut: re-arm
   * every one from the wall clock, and fire those now overdue.
   */
  afterSleep(): void {
    for (const chatId of [...this.timers.keys()]) {
      const rec = this.read(chatId);
      if (!rec) {
        this.disarm(chatId);
        continue;
      }
      if (rec.fireAt <= this.deps.now()) {
        this.disarm(chatId);
        this.deps.logger.info(
          { chatId, overdueMs: this.deps.now() - rec.fireAt },
          'wake: firing a wake that came due while the machine slept',
        );
        this.fireLogged(chatId, rec.fireAt);
      } else {
        this.arm(rec);
      }
    }
  }

  private async fire(chatId: string, armedFor?: number): Promise<void> {
    this.timers.delete(chatId);
    const rec = this.read(chatId);
    if (!rec) {
      // The timer went off but its record is gone — the loop ends here, so it
      // must be loud (this used to return without a trace).
      this.deps.logger.warn(
        { chatId, armedFor, file: this.filePath(chatId) },
        'wake: timer fired but wake.json is missing — wake lost',
      );
      return;
    }
    if (armedFor !== undefined && rec.fireAt !== armedFor) {
      // A timer armed for a record that has since been replaced: the on-disk
      // record is not the one this timer was for, so it is not due.
      this.deps.logger.warn(
        { chatId, armedFor, fireAt: rec.fireAt },
        'wake: stale timer ignored (record was replaced)',
      );
      return;
    }
    if (rec.notAfter !== undefined && this.deps.now() > rec.notAfter) {
      this.deps.logger.info({ chatId, notAfter: rec.notAfter }, 'wake: dropped (past notAfter)');
      rmSync(this.filePath(chatId), { force: true });
      return;
    }
    if (this.deps.isLimited(chatId)) {
      // Out of usage: delivering would just queue a turn behind the refused one
      // (and the whole backlog would replay when credit returned). Keep the
      // record, push the fire time out and look again shortly — the wake then
      // lands once, after credit is back.
      const held: WakeRecord = { ...rec, fireAt: this.deps.now() + LIMITED_RETRY_MS };
      this.persist(held);
      this.arm(held);
      this.deps.logger.info({ chatId }, 'wake: held — chat is waiting on a usage limit');
      return;
    }
    if (rec.every === undefined && rec.waiting !== true && this.deps.isBusy(chatId)) {
      // One-shot + the chat is mid-turn: hold it (spec/02 § Self-wake) rather
      // than queue a `[wake]` turn behind the running one. `onTurnEnd`
      // delivers it once the pump empties. One pending wake per chat, so a
      // held wake is also de-duplicated: re-arming replaces it.
      this.persist({ ...rec, waiting: true });
      this.deps.logger.info(
        { chatId },
        'wake: one-shot held — turn already running, delivering when it ends',
      );
      return;
    }
    if (rec.every !== undefined) {
      // Recurring + the chat is already busy with an unrelated turn: don't
      // deliver (and don't let `sendInput` enqueue it either — we just never
      // call `deliver`). Count the interval from the END of that turn instead
      // of from this tick (02-host.md § Self-wake): mark the loop `waiting`
      // and leave it unarmed — `onTurnEnd` (called by the host once the
      // chat's pump actually empties) is what arms the next `fireAt`, so a
      // long turn absorbs every tick that lands inside it rather than queuing
      // one behind it per tick.
      if (this.deps.isBusy(chatId)) {
        this.persist({ ...rec, waiting: true });
        this.deps.logger.info(
          { chatId },
          'wake: loop tick absorbed — turn already running, waiting for it to end',
        );
        return;
      }
      // Not busy: re-arm BEFORE delivering, same as a one-shot's "mechanically
      // guaranteed" comment below — this keeps the ordinary (non-colliding)
      // cadence exactly as before. If THIS delivery's own turn runs long
      // enough to still be going when that next fire lands, the busy branch
      // above is what catches it — and `onTurnEnd` then re-arms from when the
      // turn actually ends instead of stacking further ticks behind it.
      const next: WakeRecord = { ...rec, fireAt: this.deps.now() + rec.every };
      this.persist(next);
      this.arm(next);
      this.deps.logger.info({ chatId, nextFireAt: next.fireAt }, 'wake: loop fired, re-armed');
    } else {
      // One-shot: clear before delivering. The agent re-arms a fresh wake
      // (the adaptive loop) if it wants to continue, or does nothing to stop.
      rmSync(this.filePath(chatId), { force: true });
      this.deps.logger.info({ chatId }, 'wake: one-shot fired, cleared');
    }
    try {
      await this.deps.deliver(chatId, prefixKeepingCommandFirst(`${WAKE_PREFIX} `, rec.message));
    } catch (err) {
      this.deps.logger.error({ chatId, err }, 'wake: delivery failed');
    }
  }

  /**
   * Called by the host once a chat's turn has settled (its pump is empty
   * again). If that chat has a loop marked `waiting` — a tick was absorbed
   * while it ran, or it's the turn the loop's own delivery just started —
   * arm the next `fireAt` from NOW, measuring the interval from the end of
   * the turn rather than from whenever it fired. A no-op for any chat
   * without a waiting loop (the overwhelmingly common case: nothing to do).
   * Returns whether it actually re-armed something, so callers that emit
   * state on change know whether this changed anything.
   */
  onTurnEnd(chatId: string): boolean {
    const rec = this.read(chatId);
    if (!rec || rec.waiting !== true) return false;
    if (rec.every === undefined) {
      // A held one-shot: the turn it waited on is over, so deliver it now.
      this.fireLogged(chatId);
      return false;
    }
    this.rearmFresh(rec, rec.every);
    return true;
  }

  /** `waiting`'s way out: persist + arm a fresh `fireAt = now + every`, dropping `waiting`. */
  private rearmFresh(rec: WakeRecord, every: number): void {
    const next: WakeRecord = {
      chatId: rec.chatId,
      message: rec.message,
      createdAt: rec.createdAt,
      every,
      fireAt: this.deps.now() + every,
      ...(rec.notAfter !== undefined ? { notAfter: rec.notAfter } : {}),
    };
    this.persist(next);
    this.arm(next);
    this.deps.logger.info({ chatId: rec.chatId, nextFireAt: next.fireAt }, 'wake: loop re-armed');
  }

  private read(chatId: string): WakeRecord | null {
    const p = this.filePath(chatId);
    if (!existsSync(p)) return null;
    try {
      return WakeRecord.parse(JSON.parse(readFileSync(p, 'utf8')));
    } catch (err) {
      this.deps.logger.warn({ chatId, err }, 'wake: corrupt wake.json, dropping');
      rmSync(p, { force: true });
      return null;
    }
  }

  /**
   * Boot: load every persisted wake. Fire overdue ones once (per the chosen
   * restart policy — a wake whose time passed during downtime fires once at
   * startup; the agent's clock-check decides if it's still relevant). Arm the rest.
   */
  loadAll(chatIds: string[] = this.deps.allChatIds()): void {
    for (const chatId of chatIds) {
      this.load(chatId);
    }
  }

  /** Arm one newly imported chat's persisted wake without touching other timers. */
  load(chatId: string): void {
    const rec = this.read(chatId);
    if (!rec) return;
    if (rec.notAfter !== undefined && this.deps.now() > rec.notAfter) {
      this.deps.logger.info({ chatId }, 'wake: dropped on boot (past notAfter)');
      rmSync(this.filePath(chatId), { force: true });
      return;
    }
    if (rec.waiting === true && rec.every !== undefined) {
      // A loop left `waiting` on a turn that was running when the host
      // died. From this fresh process's point of view that turn is over —
      // there is nothing left to wait on — so boot IS the turn ending:
      // re-arm a fresh interval from now rather than re-delivering the
      // absorbed tick (the turn itself, if genuinely interrupted, is
      // resumed separately via the chat's own pending-turn replay).
      this.deps.logger.info({ chatId }, 'wake: waiting loop re-armed on boot');
      this.rearmFresh(rec, rec.every);
      return;
    }
    if (rec.fireAt <= this.deps.now()) {
      this.deps.logger.info(
        { chatId, overdueMs: this.deps.now() - rec.fireAt },
        'wake: firing overdue wake on boot',
      );
      this.fireLogged(chatId);
    } else {
      this.arm(rec);
    }
  }

  /** Stop all timers (host shutdown). */
  dispose(): void {
    for (const t of this.timers.values()) this.clearTimer(t);
    this.timers.clear();
  }
}

export { parseDelayMs } from '@patch/wire';

/** What an agent asks of `patch_wake_me` / `patch_loop`. */
export interface WakeRequest {
  in?: string | number;
  at?: string;
  every?: string | number;
  message: string;
  notAfter?: string;
  /** Whether the wake is part of the chat's goal. Absent reads as owned, as records from before the flag do. */
  ownedByGoal?: boolean;
}

/**
 * The wake a request asks for, or the loop already armed when the request only repeats it. `every`
 * makes a LOOP (spec/02 § Self-wake): the host re-arms `fireAt = now + every` on each fire. It may be
 * given alone (first fire one interval out) or with `in`/`at` (an explicit first fire, then that
 * cadence). A `notAfter` past the fire time drops the fire.
 */
export function planWake(
  chatId: string,
  req: WakeRequest,
  now: number,
  prior: WakeRecord | undefined,
): { rec: WakeRecord } | { unchanged: WakeRecord } {
  const message = req.message.trim();
  if (!message) throw new Error('scheduleWake: message is required');
  const hasIn = req.in !== undefined && req.in !== '';
  const hasAt = req.at !== undefined && req.at !== '';
  const hasEvery = req.every !== undefined && req.every !== '';
  if ((hasIn && hasAt) || (!hasIn && !hasAt && !hasEvery)) {
    throw new Error("scheduleWake: provide exactly one of 'in' or 'at'");
  }
  const every = hasEvery ? parseDelayMs(req.every!) : undefined;
  // A loop needs an interval. Zero (or a fraction that rounds to it) is not one: its record fails its
  // own schema when the timer reads it back, and the loop is dropped without ever firing.
  if (every !== undefined && every <= 0) {
    throw new Error(`scheduleWake: 'every' must be longer than zero, got ${String(req.every)}`);
  }
  let fireAt: number;
  if (hasIn) {
    fireAt = now + parseDelayMs(req.in!);
  } else if (hasAt) {
    fireAt = Date.parse(req.at!);
    if (Number.isNaN(fireAt)) throw new Error(`scheduleWake: invalid 'at' timestamp: ${req.at}`);
  } else {
    fireAt = now + every!;
  }
  let notAfter: number | undefined;
  if (req.notAfter !== undefined && req.notAfter !== '') {
    notAfter = Date.parse(req.notAfter);
    if (Number.isNaN(notAfter)) {
      throw new Error(`scheduleWake: invalid 'notAfter': ${req.notAfter}`);
    }
  }
  // Re-arming the identical loop (same message, cadence, cutoff; no explicit first fire) must not push
  // the next fire forward — an agent that re-arms to "confirm" would otherwise starve it for ever.
  if (
    prior &&
    every !== undefined &&
    !hasIn &&
    !hasAt &&
    prior.every === every &&
    prior.message === message &&
    prior.notAfter === notAfter &&
    (prior.ownedByGoal !== false) === (req.ownedByGoal !== false)
  ) {
    return { unchanged: prior };
  }
  return {
    rec: {
      chatId,
      message,
      fireAt,
      createdAt: now,
      ...(req.ownedByGoal !== undefined ? { ownedByGoal: req.ownedByGoal } : {}),
      ...(notAfter !== undefined ? { notAfter } : {}),
      ...(every !== undefined ? { every } : {}),
    },
  };
}
