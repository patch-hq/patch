import { DEFAULT_LIMIT_BEHAVIOUR, type LimitBehaviour } from '@patch/wire';
import type { LimitNext, TurnLimit } from '@patch/wire';
import { harnessTraitsForModel } from '../harnesses.js';
import type { ChatPart } from './context.js';
import { KeyedTimers } from './keyedTimers.js';
import { backoffMs, RETRY_POLICY, type RetryClass } from '../retryPolicy.js';

const RESUME_ADMIT_TIMEOUT_MS = 30_000;
const WAIT_TIMER = '\0wait:';

export type ParkHost = ChatPart<
  'recovery' | 'accounts' | 'runs' | 'refusals' | 'startup',
  'resumeAdmitTimeoutMs' | 'providerReachable' | 'retryDelayMs'
>;

export interface ParkRequest {
  message: string;
  localId: string | undefined;
  /** The seq of the user bubble the turn is already drawn as, so a re-send folds back onto it. */
  retryOfSeq: number | undefined;
  /** The provider took the turn's message before it stopped. */
  taken?: boolean;
  limitNext?: LimitNext;
  limit?: TurnLimit;
  resumeAt?: number;
}

/** What a turn waits for before it goes again, and when a timed wait ends. */
export interface Wait {
  cause: RetryClass;
  attempt: number;
  retryAt?: number;
}

/**
 * Turns waiting out a usage limit or for their provider to be reachable again: the timers and
 * the staggered line that releases parked chats. The owed record itself lives in
 * `RecoveryOwner`; this decides when it is sent again.
 */
export class ParkRegistry {
  private readonly timers = new KeyedTimers();
  private readonly armed = new Set<string>();
  private behaviour: LimitBehaviour = DEFAULT_LIMIT_BEHAVIOUR;
  private readonly scopeResets = new Map<string, { session?: number; week?: number }>();

  private readonly line: Array<{ chatId: string; start: () => Promise<void> | undefined }> = [];
  private draining = false;
  private readonly admits = new Map<string, () => void>();
  /** Why each chat's turn waits to go again, from the retry policy (retryPolicy.ts). Memory only: a restart waits for the first event. */
  private readonly waits = new Map<string, Wait>();
  /** Times in a row each chat's turn has waited on a timer for the class, forgotten when a turn settles. */
  private readonly tries = new Map<string, { outage: number; broken: number }>();

  constructor(private readonly host: ParkHost) {}

  get limitBehaviour(): LimitBehaviour {
    return this.behaviour;
  }

  setLimitBehaviour(behaviour: LimitBehaviour): void {
    this.behaviour = behaviour;
  }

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
        ...(req.limitNext !== undefined ? { limitNext: req.limitNext } : {}),
        ...(req.limit !== undefined ? { limit: req.limit } : {}),
      },
      req.resumeAt,
    );
  }

  /**
   * A turn safe to go on from waits as its class says (retryPolicy.ts): `network` for an event, `outage` and
   * `broken` for a timer that doubles. It goes through the resume line when the wait ends.
   */
  parkWait(chatId: string, req: ParkRequest, cause: RetryClass): void {
    this.park(chatId, req, 'connection');
    if (cause === 'network') {
      this.waits.set(chatId, { cause, attempt: 1 });
      return;
    }
    const counts = this.tries.get(chatId) ?? { outage: 0, broken: 0 };
    counts[cause] += 1;
    this.tries.set(chatId, counts);
    const delay = (this.host.opts.retryDelayMs ?? backoffMs)(cause, counts[cause]);
    this.waits.set(chatId, { cause, attempt: counts[cause], retryAt: this.host.now() + delay });
    this.timers.set(WAIT_TIMER + chatId, delay, () =>
      this.enqueue(chatId, () => this.release(chatId)),
    );
  }

  /**
   * A side branch's turn could not reach its provider: it waits on its own, looking at the same slowing pace,
   * and `resume` sends it on that branch. Nothing is owed on the chat (spec/12 § Continue): the chat's own track is untouched.
   */
  waitOnBranch(
    chatId: string,
    branchId: string,
    origin: string,
    resume: () => Promise<void>,
    ms: number = RETRY_POLICY.outage.firstMs,
  ): void {
    const key = `\0side\0${chatId}\0${branchId}`;
    this.timers.set(key, ms, () => {
      void (async () => {
        if (!(await this.host.opts.providerReachable(origin))) {
          this.waitOnBranch(
            chatId,
            branchId,
            origin,
            resume,
            Math.min(ms * 2, RETRY_POLICY.outage.capMs),
          );
          return;
        }
        this.host.logger.info(
          { chatId, branchId, origin },
          'provider reachable again: resuming the side branch',
        );
        await resume();
      })().catch((err: unknown) => {
        this.host.logger.error(
          { chatId, branchId, err },
          'side branch could not be resumed after its wait',
        );
      });
    });
  }

  /** The branch's turn was ended on purpose: it no longer waits. */
  cancelBranchWait(chatId: string, branchId: string): void {
    this.timers.clear(`\0side\0${chatId}\0${branchId}`);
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

  /** Release every waiting chat whose provider answers; the rest wait for the next event. */
  private async look(): Promise<void> {
    const byOrigin = new Map<string, string[]>();
    for (const chatId of this.host.recovery.connectionParks()) {
      if (this.waits.get(chatId)?.cause === 'broken') continue;
      const origin = harnessTraitsForModel(this.host.chatState.get(chatId)?.model).apiOrigin;
      if (origin === undefined) continue;
      byOrigin.set(origin, [...(byOrigin.get(origin) ?? []), chatId]);
    }
    for (const [origin, chatIds] of byOrigin) {
      if (!(await this.host.opts.providerReachable(origin))) continue;
      this.host.logger.info(
        { origin, chats: chatIds.length },
        'provider reachable again: resuming the turns that waited for it',
      );
      for (const chatId of chatIds) this.enqueue(chatId, () => this.release(chatId));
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
    this.host.accounts.allowAnyAccount(chatId);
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

  /** What a parked chat waits for: its own recorded behaviour, else the current setting. */
  private limitNextOf(chatId: string): LimitNext {
    return this.host.recovery.parked(chatId)?.limitNext ?? this.behaviour;
  }

  /**
   * Credit is seen somewhere (spec/10 § Limits): every chat stopped for credit is told and
   * shows Continue. Nothing is started. Returns how many chats were newly told.
   */
  offerCredit(): number {
    let offered = 0;
    for (const chatId of this.host.recovery.creditParks()) {
      if (!harnessTraitsForModel(this.host.chatState.get(chatId)?.model).rateLimitSweeps) continue;
      if (!this.host.recovery.offerCredit(chatId)) continue;
      this.host.emitState(chatId);
      offered += 1;
    }
    return offered;
  }

  /**
   * After a restart: a park whose stated reset has passed is released, and one whose reset is
   * still ahead has its reset re-armed. A park with no stated reset waits for the user.
   */
  releaseRestored(): { released: string[]; armed: string[] } {
    const released: string[] = [];
    const armed: string[] = [];
    const now = this.host.now();
    for (const chatId of this.host.recovery.creditParks()) {
      if (this.armed.has(chatId) || this.host.runs.has(chatId)) continue;
      const next = this.limitNextOf(chatId);
      if (next === 'ask' || next === 'switch_provider') continue;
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
    // The waits for a connection did not survive the restart: look once now.
    if (this.host.recovery.connectionParks().length > 0) this.lookForConnection();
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
