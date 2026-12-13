import { randomUUID } from 'node:crypto';
import type { TurnLimit } from '@patch/wire';
import { harnessTraitsForModel } from '../harnesses.js';
import type { ChatPart } from './context.js';
import { KeyedTimers } from './keyedTimers.js';
import type { ChatMeta } from '../meta.js';
import { backoffMs, type RetryClass } from '../retryPolicy.js';
import { accountKey } from './accountRoute.js';
import type { PendingTurn } from './recovery.js';

const RESUME_ADMIT_TIMEOUT_MS = 30_000;
const WAIT_TIMER = '\0wait:';

export type ParkHost = ChatPart<
  'recovery' | 'accounts' | 'runs' | 'refusals' | 'startup' | 'metaStore' | 'sideTurns',
  'resumeAdmitTimeoutMs' | 'providerReachable' | 'retryDelayMs' | 'accountService'
>;

export interface ParkRequest {
  message: string;
  localId: string | undefined;
  /** The seq of the user bubble the turn is already drawn as, so a re-send folds back onto it. */
  retryOfSeq: number | undefined;
  /** The provider took the turn's message before it stopped. */
  taken?: boolean;
  limit?: TurnLimit;
  resumeAt?: number;
}

/** What a turn waits for before it goes again, and when a timed wait ends. */
export interface Wait {
  cause: RetryClass;
  attempt: number;
  retryAt?: number;
  /** The provider cannot be reached although the host's server link is up (`outage` class, said as such). */
  unreachable?: true;
}

/** A side branch's turn waiting to go again, by the same policy as the chat's own. `message` is what goes on the branch when the wait ends. */
interface BranchWait {
  chatId: string;
  branchId: string;
  /** What it waits for: the connection by the retry classes, or credit (an event, or the stated reset). */
  wait: Wait | 'credit';
  message: string;
  /** The reset a credit wait ends at, when one was stated. */
  resumeAt?: number;
}

/**
 * Turns waiting out a usage limit or for their provider to be reachable again: the timers and
 * the staggered line that releases parked chats. The owed record itself lives in
 * `RecoveryOwner`; this decides when it is sent again.
 */
export class ParkRegistry {
  private readonly timers = new KeyedTimers();
  private readonly armed = new Set<string>();
  private readonly scopeResets = new Map<string, { session?: number; week?: number }>();

  private readonly line: Array<{ chatId: string; start: () => Promise<void> | undefined }> = [];
  private draining = false;
  private readonly admits = new Map<string, () => void>();
  /** Why each chat's turn waits to go again, from the retry policy (retryPolicy.ts). Memory only: a restart waits for the first event. */
  private readonly waits = new Map<string, Wait>();
  /** Times in a row each chat's turn has waited on a timer for the class, forgotten when a turn settles. */
  private readonly tries = new Map<string, { outage: number; broken: number }>();
  /** Side branches' turns waiting the same way, by `branchKey`; their tries live in `tries` under the same key. */
  private readonly branchWaits = new Map<string, BranchWait>();

  constructor(private readonly host: ParkHost) {}

  // -- what is waiting -------------------------------------------------------

  /** Stalled on credit: parked for it, or its reset timer is armed. */
  waitingOnCredit(chatId: string): boolean {
    return this.host.recovery.parkedOnCredit(chatId) || this.armed.has(chatId);
  }

  // -- parking ---------------------------------------------------------------

  /** Record a turn as owed while it waits, and write that to disk. */
  park(chatId: string, req: ParkRequest, waitingFor: 'credit' | 'connection' = 'credit'): void {
    // A park is the SAME turn waiting to go round again, so it keeps its origin (spec/09).
    const origin = this.host.chatState.get(chatId)?.turnOrigin;
    this.host.recovery.park(
      chatId,
      {
        message: req.message,
        ...(req.localId !== undefined ? { localId: req.localId } : {}),
        ...(origin && origin !== 'user' ? { origin } : {}),
        ...(req.retryOfSeq !== undefined ? { retryOfSeq: req.retryOfSeq } : {}),
        ...(req.taken ? { taken: true as const } : {}),
        waitingFor,
        ...(req.limit !== undefined ? { limit: req.limit } : {}),
      },
      req.resumeAt,
    );
  }

  /**
   * A turn safe to go on from waits as its class says (retryPolicy.ts): `network` for an event, `outage` and
   * `broken` for a timer that doubles. It goes through the resume line when the wait ends.
   */
  parkWait(chatId: string, req: ParkRequest, cause: RetryClass, unreachable = false): void {
    this.park(chatId, req, 'connection');
    this.waits.set(
      chatId,
      this.schedule(chatId, WAIT_TIMER + chatId, cause, unreachable, () =>
        this.enqueue(chatId, () => this.release(chatId)),
      ),
    );
  }

  /**
   * A side branch's turn waits by the same policy, and `message` is sent on that branch when the wait ends.
   * The chat's own track is untouched; the wait is kept on the chat's meta under the branch (`branchWaits`)
   * so a restart finds it.
   */
  waitOnBranch(
    chatId: string,
    branchId: string,
    cause: RetryClass,
    unreachable: boolean,
    message: string,
  ): void {
    const key = accountKey(chatId, branchId);
    const wait = this.schedule(key, WAIT_TIMER + key, cause, unreachable, () =>
      this.releaseBranch(key),
    );
    this.branchWaits.set(key, { chatId, branchId, wait, message });
    this.keepBranchWait(chatId, branchId, { message, waitingFor: 'connection' });
  }

  /** A side branch's turn waits for credit, as the chat's own does: released by `creditSeen`, or at the stated reset. */
  waitOnBranchCredit(
    chatId: string,
    branchId: string,
    message: string,
    limit: TurnLimit,
    resumeAt: number | undefined,
  ): void {
    const key = accountKey(chatId, branchId);
    this.branchWaits.set(key, {
      chatId,
      branchId,
      wait: 'credit',
      message,
      ...(resumeAt !== undefined ? { resumeAt } : {}),
    });
    this.keepBranchWait(chatId, branchId, { message, waitingFor: 'credit', limit });
    if (resumeAt !== undefined)
      this.timers.set(WAIT_TIMER + key, resumeAt - this.host.now(), () => this.releaseBranch(key));
  }

  /** After a restart: the branches' waits on disk wait again, for what they waited for, and look at once (`releaseRestored`). */
  restoreBranchWaits(chatId: string, waits: NonNullable<ChatMeta['branchWaits']>): void {
    for (const [branchId, turn] of Object.entries(waits)) {
      this.branchWaits.set(accountKey(chatId, branchId), {
        chatId,
        branchId,
        wait: turn.waitingFor === 'credit' ? 'credit' : { cause: 'network', attempt: 1 },
        message: turn.message,
        ...(turn.limit?.resetsAt !== undefined ? { resumeAt: turn.limit.resetsAt } : {}),
      });
    }
  }

  /** Write (or, with undefined, remove) one branch's wait on the chat's meta. */
  private keepBranchWait(chatId: string, branchId: string, turn: PendingTurn | undefined): void {
    const meta = this.host.metaStore.read(chatId);
    if (!meta || (turn === undefined && meta.branchWaits?.[branchId] === undefined)) return;
    this.host.metaStore.update(chatId, (m) => {
      const { [branchId]: _gone, ...rest } = m.branchWaits ?? {};
      const branchWaits = turn ? { ...rest, [branchId]: turn } : rest;
      const { branchWaits: _prev, ...others } = m;
      return Object.keys(branchWaits).length > 0 ? { ...others, branchWaits } : others;
    });
  }

  /** Count the try and, for a class that waits on a timer, arm it; `network` waits for an event alone. */
  private schedule(
    key: string,
    timer: string,
    cause: RetryClass,
    unreachable: boolean,
    release: () => void,
  ): Wait {
    if (cause === 'network') return { cause, attempt: 1 };
    const counts = this.tries.get(key) ?? { outage: 0, broken: 0 };
    counts[cause] += 1;
    this.tries.set(key, counts);
    const delay = (this.host.opts.retryDelayMs ?? backoffMs)(cause, counts[cause]);
    this.timers.set(timer, delay, release);
    return {
      cause,
      attempt: counts[cause],
      retryAt: this.host.now() + delay,
      ...(unreachable ? { unreachable: true as const } : {}),
    };
  }

  private releaseBranch(key: string): void {
    const entry = this.branchWaits.get(key);
    if (!entry) return;
    this.timers.clear(WAIT_TIMER + key);
    this.branchWaits.delete(key);
    this.keepBranchWait(entry.chatId, entry.branchId, undefined);
    this.host.accounts.endAttempts(key);
    this.host.sideTurns
      .send({
        chatId: entry.chatId,
        branchId: entry.branchId,
        message: entry.message,
        localId: randomUUID(),
      })
      .catch((err: unknown) => {
        this.host.logger.error(
          { chatId: entry.chatId, branchId: entry.branchId, err },
          'side branch could not be resumed after its wait',
        );
      });
  }

  /** The branch's turn was ended on purpose: it no longer waits. */
  cancelBranchWait(chatId: string, branchId: string): void {
    const key = accountKey(chatId, branchId);
    this.timers.clear(WAIT_TIMER + key);
    this.branchWaits.delete(key);
    this.tries.delete(key);
    this.host.accounts.endAttempts(accountKey(chatId, branchId));
    this.keepBranchWait(chatId, branchId, undefined);
  }

  /** Times in a row this branch's turn has been tried again for a failure nothing named. */
  branchBrokenTries(chatId: string, branchId: string): number {
    return this.tries.get(accountKey(chatId, branchId))?.broken ?? 0;
  }

  /** The branch's turn is no longer waiting on a policy: the next failure starts afresh. */
  forgetBranchTries(chatId: string, branchId: string): void {
    this.tries.delete(accountKey(chatId, branchId));
  }

  /** Why this chat's turn is waiting, when it waits to go again. */
  waitOf(chatId: string): Wait | undefined {
    return this.host.recovery.parkedOnConnection(chatId)
      ? (this.waits.get(chatId) ?? { cause: 'network', attempt: 1 })
      : undefined;
  }

  /** Times in a row this chat's turn has been tried again for a failure nothing named. */
  brokenTries(chatId: string): number {
    return this.tries.get(chatId)?.broken ?? 0;
  }

  forgetTries(chatId: string): void {
    this.tries.delete(chatId);
  }

  /**
   * An event says the network may be back (the host's server link returned, another turn got an answer): every
   * turn waiting on the connection or on an erroring provider looks now. A `broken` wait keeps its own timer.
   */
  lookForConnection(): void {
    void this.look();
  }

  /** Release every waiting turn whose provider answers; the rest wait for the next event. */
  private async look(): Promise<void> {
    const byOrigin = new Map<string, Array<() => void>>();
    const add = (model: string | undefined, release: () => void): void => {
      const origin = harnessTraitsForModel(model).apiOrigin;
      if (origin !== undefined) byOrigin.set(origin, [...(byOrigin.get(origin) ?? []), release]);
    };
    for (const chatId of this.host.recovery.connectionParks()) {
      if (this.waits.get(chatId)?.cause === 'broken') continue;
      add(this.host.chatState.get(chatId)?.model, () =>
        this.enqueue(chatId, () => this.release(chatId)),
      );
    }
    for (const [key, b] of this.branchWaits) {
      if (b.wait === 'credit' || b.wait.cause === 'broken') continue;
      add(this.host.chatState.get(b.chatId)?.model, () => this.releaseBranch(key));
    }
    for (const [origin, releases] of byOrigin) {
      if (!(await this.host.opts.providerReachable(origin))) continue;
      this.host.logger.info(
        { origin, turns: releases.length },
        'provider reachable again: resuming the turns that waited for it',
      );
      for (const release of releases) release();
    }
  }

  /** Release a credit park through the resume line when its reset arrives. */
  armReset(chatId: string, at: number): void {
    this.host.recovery.setResumeAt(chatId, at);
    this.arm(chatId, at - this.host.now(), () => this.enqueue(chatId, () => this.release(chatId)));
  }

  // -- ending a wait ----------------------------------------------------------

  /** Drop the timer; the owed record stays. */
  disarm(chatId: string): void {
    this.timers.clear(chatId);
    this.timers.clear(WAIT_TIMER + chatId);
    this.waits.delete(chatId);
    this.armed.delete(chatId);
  }

  /** A turn settled: the next failure starts from the first account. */
  settled(chatId: string): void {
    this.tries.delete(chatId);
    this.host.accounts.endAttempts(chatId);
    this.host.recovery.unpark(chatId);
    // A turn got an answer, so the network is up: whatever waits on it looks now.
    if (this.host.recovery.connectionParks().length > 0) this.lookForConnection();
  }

  /** A turn parked on a limit is still owed, and its timer would re-send it, un-archiving the chat. */
  clear(chatId: string): void {
    this.disarm(chatId);
    this.tries.delete(chatId);
    this.host.accounts.endAttempts(chatId);
  }

  dispose(): void {
    this.timers.dispose();
    this.armed.clear();
    this.waits.clear();
    this.tries.clear();
    this.branchWaits.clear();
    this.scopeResets.clear();
  }

  // -- reset windows -----------------------------------------------------------

  /** Track the latest `resetsAt` per chat and scope, so auto-resume waits for the SOONEST window. */
  noteScopeReset(chatId: string, scope: 'session' | 'week', resetsAt: number): void {
    this.scopeResets.set(chatId, { ...this.scopeResets.get(chatId), [scope]: resetsAt });
  }

  scopeResetsOf(chatId: string): { session?: number; week?: number } | undefined {
    return this.scopeResets.get(chatId);
  }

  // -- releasing --------------------------------------------------------------

  /** Run ONE parked chat's turn now, abandoning the wait. False when it owes nothing. */
  resumeNow(chatId: string): boolean {
    const pending = this.host.recovery.parked(chatId);
    if (!pending && !this.armed.has(chatId)) {
      // A press with nothing parked means the surface's copy of the pause has
      // outlived the host's: say so with a fresh state.
      this.host.emitState(chatId);
      this.host.logger.info({ chatId }, 'resume-now with nothing parked — nothing to resume');
      return false;
    }
    this.disarm(chatId);
    this.tries.delete(chatId);
    this.host.refusals.forget(chatId);
    this.host.recovery.unpark(chatId);
    // The user is asserting the situation changed: the spent account is eligible again.
    this.host.accounts.forgetTried(chatId);
    // Before the re-send: a send that re-acks a duplicate localId emits no state.
    if (pending) this.host.recovery.markSending(chatId);
    this.host.emitState(chatId);
    if (!pending) return true;
    this.host.startup.refuseVisibly(
      chatId,
      this.host.recovery.resend(chatId, pending, this.resumeLocalId('manual', chatId), {
        ahead: true,
      }),
    );
    return true;
  }

  private release(chatId: string): Promise<void> | undefined {
    const pending = this.host.recovery.parked(chatId);
    if (!pending) return undefined;
    this.disarm(chatId);
    this.host.recovery.unpark(chatId);
    this.host.recovery.markSending(chatId);
    this.host.emitState(chatId);
    return this.host.recovery.resend(chatId, pending, this.resumeLocalId('rl', chatId), {
      ahead: true,
    });
  }

  private resumeLocalId(kind: 'manual' | 'rl', chatId: string): string {
    return `${kind}-resume-${chatId}-${this.host.now()}`;
  }

  /**
   * Credit is seen somewhere (a reading, a sign-in, a cap lifted): every chat waiting for credit whose own route now
   * has an account with some goes through the resume line. A pinned chat's route is its account alone, an Automatic
   * chat's is the whole order, so one account's return releases only the chats that may use it. Returns how many.
   */
  creditSeen(): number {
    const chats = this.host.recovery.creditParks().filter((chatId) => this.releaseIfCredit(chatId));
    let branches = 0;
    for (const [key, b] of this.branchWaits) {
      if (b.wait !== 'credit' || !this.routeHasCredit(b.chatId)) continue;
      this.releaseBranch(key);
      branches += 1;
    }
    return chats.length + branches;
  }

  /** Can this chat's own route run a turn: the provider sweeps for credit and the account service says some is left. */
  private routeHasCredit(chatId: string): boolean {
    return (
      harnessTraitsForModel(this.host.chatState.get(chatId)?.model).rateLimitSweeps &&
      this.host.opts.accountService.hostOutOfCredit(chatId) !== true
    );
  }

  /** Release a chat waiting for credit when its own route has an account with some; true when it did. */
  releaseIfCredit(chatId: string): boolean {
    if (!this.host.recovery.parkedOnCredit(chatId)) return false;
    if (!this.routeHasCredit(chatId)) return false;
    this.enqueue(chatId, () => this.release(chatId));
    return true;
  }

  /**
   * After a restart: a park whose stated reset has passed is released, and one whose reset is still ahead has its
   * reset re-armed. A park with no stated reset waits for the first reading that shows credit.
   */
  releaseRestored(): { released: string[]; armed: string[] } {
    const released: string[] = [];
    const armed: string[] = [];
    const now = this.host.now();
    for (const chatId of this.host.recovery.creditParks()) {
      if (this.armed.has(chatId) || this.host.runs.has(chatId)) continue;
      const resetsAt = this.host.recovery.parked(chatId)?.limit?.resetsAt;
      if (resetsAt === undefined) continue;
      if (resetsAt <= now) {
        released.push(chatId);
        this.enqueue(chatId, () => this.release(chatId));
      } else {
        armed.push(chatId);
        this.armReset(chatId, resetsAt);
        this.host.emitState(chatId);
      }
    }
    // A side branch's credit wait is the same: its stated reset passed releases it, one ahead is timed again.
    for (const [key, b] of this.branchWaits) {
      if (b.wait !== 'credit' || b.resumeAt === undefined) continue;
      if (b.resumeAt <= now) this.releaseBranch(key);
      else this.timers.set(WAIT_TIMER + key, b.resumeAt - now, () => this.releaseBranch(key));
    }
    // The waits for a connection did not survive the restart: look once now. So did no credit wait for a reading.
    if (this.host.recovery.connectionParks().length > 0 || this.branchWaits.size > 0)
      this.lookForConnection();
    this.creditSeen();
    if (released.length + armed.length > 0) {
      this.host.logger.info(
        { released, armed },
        'resume: parks carried over a restart — released where the stated reset has passed, re-armed where it is ahead',
      );
    }
    return { released, armed };
  }

  // -- the resume line ----------------------------------------------------------

  private arm(chatId: string, delayMs: number, fn: () => void): void {
    this.armed.add(chatId);
    this.timers.set(chatId, delayMs, () => {
      this.armed.delete(chatId);
      fn();
    });
  }

  /**
   * Released chats start one by one, staggered: a limit reset that released
   * every parked chat in one tick started dozens of turns at once on a box that
   * runs a few. The next is admitted once the one in front got past the
   * provider's limit check (its first model output, its end, or a short wait),
   * and the line HOLDS when the head was refused again.
   */
  private enqueue(chatId: string, start: () => Promise<void> | undefined): void {
    if (!this.line.some((e) => e.chatId === chatId)) this.line.push({ chatId, start });
    // Also when it was already in line: that is how a held line is restarted.
    void this.drain();
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.line.length > 0) {
        const head = this.line.shift()!;
        let timer: NodeJS.Timeout | undefined;
        const admitted = new Promise<void>((resolve) => {
          this.admits.set(head.chatId, resolve);
          timer = setTimeout(
            resolve,
            this.host.opts.resumeAdmitTimeoutMs ?? RESUME_ADMIT_TIMEOUT_MS,
          );
        });
        let settled: Promise<void> | undefined;
        try {
          settled = head.start();
        } catch (err) {
          this.host.logger.error({ err, chatId: head.chatId }, 'resume: turn failed to start');
        }
        await Promise.race([
          admitted,
          (settled ?? Promise.resolve()).catch((err: unknown) =>
            this.host.events.backgroundFailure(head.chatId, 'resume: turn failed to start', err),
          ),
        ]);
        clearTimeout(timer);
        this.admits.delete(head.chatId);
        if (this.host.recovery.parked(head.chatId) !== undefined) {
          this.line.unshift(head);
          this.host.logger.warn(
            { chatId: head.chatId, waiting: this.line.length },
            'resume: the first turn in line was parked again — holding the rest',
          );
          return;
        }
      }
    } finally {
      this.draining = false;
    }
  }

  /** The provider accepted this chat's released turn, or the turn is over: let the line move. */
  admit(chatId: string): void {
    const admit = this.admits.get(chatId);
    if (!admit) return;
    this.admits.delete(chatId);
    admit();
  }
}
