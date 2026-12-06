import { DEFAULT_LIMIT_BEHAVIOUR, type LimitBehaviour } from '@patch/wire';
import type { LimitNext, TurnLimit } from '@patch/wire';
import { harnessTraitsForModel } from '../harnesses.js';
import { backoffMs } from '../errorClass.js';
import { isOverloadedError } from '../limitFailure.js';
import type { OwedTurns } from '../owedTurn.js';
import type { AccountRoute } from './accountRoute.js';
import type { ChatHostCore } from './hostCore.js';
import { KeyedTimers } from './keyedTimers.js';

/**
 * Backoff ladder for retrying a turn that died on a generic SDK error, in ms.
 * Its length IS the retry ceiling. A delegated child has a parent waiting on it
 * and nobody watching it, so it keeps retrying through a long host-wide fault.
 */
const SDK_RETRY_BACKOFF_MS = [10_000, 30_000, 90_000];
const SUBAGENT_RETRY_BACKOFF_MS = [...SDK_RETRY_BACKOFF_MS, 300_000, 900_000, 1_800_000, 3_600_000];

export interface ParkHost extends ChatHostCore {
  readonly owed: OwedTurns;
  readonly accounts: AccountRoute;
  /** A turn is running for the chat. */
  isRunning(chatId: string): boolean;
  isDelegate(chatId: string): boolean;
  onRetryScheduled(chatId: string, errMsg: string): void;
  /** The turn's reason for refusal is no longer current. */
  forgetRefusal(chatId: string): void;
  /** Say it in the chat when an owed turn's send fails to start. */
  refuseVisibly(chatId: string, sending: Promise<void> | undefined): void;
  persistPendingTurn(chatId: string): void;
  /** Is there credit on any account this host holds for the chat? Undefined when it cannot say. */
  hostOutOfCredit(chatId: string): boolean | undefined;
  /** How long the resume line waits for the head's first model output before admitting the next. */
  readonly resumeAdmitTimeoutMs: number;
}

export interface ParkRequest {
  message: string;
  localId: string | undefined;
  /** The seq of the user bubble the turn is already drawn as, so a re-send folds back onto it. */
  retryOfSeq: number | undefined;
  limitNext?: LimitNext;
  limit?: TurnLimit;
  resumeAt?: number;
}

type Reason = 'credit' | 'retry';

/**
 * Turns waiting out a limit or a transient failure: the one timer per chat,
 * the retry ladders, and the staggered line that releases parked chats. The
 * owed record itself lives in `OwedTurns`; this decides when it is sent again.
 * One entry per chat, so a chat cannot be both credit-parked and retrying.
 */
export class ParkRegistry {
  private readonly timers = new KeyedTimers();
  private readonly armed = new Map<string, Reason>();
  private behaviour: LimitBehaviour = DEFAULT_LIMIT_BEHAVIOUR;
  private readonly sdkRetryCount = new Map<string, number>();
  private readonly overloadRetryCount = new Map<string, number>();
  private readonly scopeResets = new Map<string, { session?: number; week?: number }>();

  private readonly line: Array<{ chatId: string; start: () => Promise<void> | undefined }> = [];
  private draining = false;
  private readonly admits = new Map<string, () => void>();

  constructor(private readonly host: ParkHost) {}

  get limitBehaviour(): LimitBehaviour {
    return this.behaviour;
  }

  setLimitBehaviour(behaviour: LimitBehaviour): void {
    this.behaviour = behaviour;
  }

  // -- what is waiting -------------------------------------------------------

  /** A retry's timer is armed. */
  retryArmed(chatId: string): boolean {
    return this.armed.get(chatId) === 'retry';
  }

  /** Stalled on credit: parked for it, or its reset timer is armed. */
  waitingOnCredit(chatId: string): boolean {
    return this.host.owed.parkedOnCredit(chatId) || this.armed.get(chatId) === 'credit';
  }

  hasCreditParks(): boolean {
    return this.host.owed.creditParks().length > 0;
  }

  /** Parked on credit with no reset timer armed and nothing running: after a restart, every credit park. */
  hasOrphanedCreditParks(): boolean {
    return this.host.owed
      .creditParks()
      .some((id) => this.armed.get(id) !== 'credit' && !this.host.isRunning(id));
  }

  // -- parking ---------------------------------------------------------------

  /** Record a turn as owed while it waits, and write that to disk. */
  park(chatId: string, reason: Reason, req: ParkRequest): void {
    // A park is the SAME turn waiting to go round again, so it keeps its origin (spec/09).
    const origin = this.host.chatState.get(chatId)?.turnOrigin;
    this.host.owed.park(
      chatId,
      reason,
      {
        message: req.message,
        ...(req.localId !== undefined ? { localId: req.localId } : {}),
        ...(origin && origin !== 'user' ? { origin } : {}),
        ...(req.retryOfSeq !== undefined ? { retryOfSeq: req.retryOfSeq } : {}),
        waitingFor: reason,
        ...(req.limitNext !== undefined ? { limitNext: req.limitNext } : {}),
        ...(req.limit !== undefined ? { limit: req.limit } : {}),
      },
      req.resumeAt,
    );
  }

  /** Release a credit park through the resume line when its reset arrives. */
  armReset(chatId: string, at: number): void {
    this.host.owed.setResumeAt(chatId, at);
    this.arm(chatId, 'credit', at - this.host.now(), () =>
      this.enqueue(chatId, () => this.release(chatId, 'rl')),
    );
  }

  /**
   * Re-send a turn that died on a transient failure, with a widening backoff and
   * a hard ceiling. A 529 backs off from 5 s to a 60 s cap for as long as the
   * provider stays overloaded; every other error is on the ladder (spec/12).
   */
  /**
   * The next rung of the retry ladder for the failing turn on `key` (a chat, or one of its side
   * branches), counted per key. Absent once the ladder is spent.
   */
  nextRung(
    chatId: string,
    key: string,
    errMsg: string,
  ): { attempt: number; delayMs: number; notice: string } | undefined {
    const overloaded = isOverloadedError(errMsg);
    const ladder = this.host.isDelegate(chatId) ? SUBAGENT_RETRY_BACKOFF_MS : SDK_RETRY_BACKOFF_MS;
    const counts = overloaded ? this.overloadRetryCount : this.sdkRetryCount;
    const attempt = (counts.get(key) ?? 0) + 1;
    if (!overloaded && attempt > ladder.length) {
      this.host.logger.error(
        { chatId, key, attempt, err: errMsg },
        'sdk error: retries exhausted, leaving the turn failed',
      );
      return undefined;
    }
    counts.set(key, attempt);
    const delayMs = overloaded ? backoffMs(attempt, 5_000, 60_000) : (ladder[attempt - 1] ?? 0);
    const notice = overloaded
      ? `Provider overloaded, retrying (attempt ${attempt})`
      : `Provider error, retrying (attempt ${attempt} of ${ladder.length})`;
    this.host.logger.warn(
      { chatId, key, attempt, delayMs, err: errMsg },
      'sdk error: scheduling retry',
    );
    return { attempt, delayMs, notice };
  }

  /** The turn on `key` got through: its next failure starts from the first rung. */
  endRetries(key: string): void {
    this.sdkRetryCount.delete(key);
    this.overloadRetryCount.delete(key);
  }

  scheduleRetry(
    chatId: string,
    prompt: string,
    errMsg: string,
    retryOfSeq: number | undefined,
  ): void {
    const rung = this.nextRung(chatId, chatId, errMsg);
    if (!rung) return;
    const { attempt: next, delayMs, notice } = rung;
    this.park(chatId, 'retry', {
      message: prompt,
      localId: undefined,
      retryOfSeq,
      resumeAt: this.host.now() + delayMs,
    });
    if (next === 1) this.host.onRetryScheduled(chatId, errMsg);
    this.arm(chatId, 'retry', delayMs, () =>
      this.resendRetried(chatId, `sdk-retry-${chatId}-${next}`, notice),
    );
    this.host.emitState(chatId);
  }

  private resendRetried(chatId: string, localIdPrefix: string, notice: string): void {
    const parked = this.host.owed.parked(chatId);
    // A turn that arrived while we were waiting has already settled the park,
    // and a stop or delete means nobody wants this one any more.
    if (parked?.waitingFor !== 'retry' || !this.host.chatState.get(chatId)) return;
    this.host.owed.unpark(chatId);
    this.host.events.notice(chatId, notice);
    // A FRESH localId per attempt: (chatId, localId) is the idempotency key, so
    // the failed turn's id would be deduped and the retry never happen.
    this.host.refuseVisibly(
      chatId,
      this.host.owed.resend(chatId, parked, `${localIdPrefix}-${this.host.now()}`),
    );
  }

  // -- ending a wait ----------------------------------------------------------

  /** Drop the timer; the owed record stays. */
  disarm(chatId: string): void {
    this.timers.clear(chatId);
    this.armed.delete(chatId);
  }

  /** A person's new message is a new try: it gets the whole retry ladder. */
  newTry(chatId: string): void {
    this.sdkRetryCount.delete(chatId);
  }

  /** A turn settled: the next failure starts from the first backoff step and the first account. */
  settled(chatId: string): void {
    this.overloadRetryCount.delete(chatId);
    this.sdkRetryCount.delete(chatId);
    this.host.accounts.endAttempts(chatId);
    this.host.owed.unpark(chatId);
  }

  /** A turn parked on a limit or backoff is still owed, and its timer would re-send it, un-archiving the chat. */
  clear(chatId: string): void {
    this.disarm(chatId);
    this.sdkRetryCount.delete(chatId);
    this.overloadRetryCount.delete(chatId);
    this.host.accounts.endAttempts(chatId);
  }

  /**
   * Stop pressed while a failed turn waits to be sent again: no turn is in
   * flight to abort, so what Stop ends is the re-send. Returns whether anything was waiting.
   */
  cancelRetryOnStop(chatId: string): boolean {
    if (!this.retryArmed(chatId)) return false;
    this.disarm(chatId);
    this.sdkRetryCount.delete(chatId);
    this.overloadRetryCount.delete(chatId);
    this.host.owed.unpark(chatId);
    this.host.persistPendingTurn(chatId);
    this.host.logger.info({ chatId }, 'stop: cancelled the retry a failed turn was waiting on');
    this.host.emitState(chatId);
    return true;
  }

  dispose(): void {
    this.timers.dispose();
    this.armed.clear();
    this.sdkRetryCount.clear();
    this.overloadRetryCount.clear();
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
    const pending = this.host.owed.parkedOnCredit(chatId)
      ? this.host.owed.parked(chatId)
      : undefined;
    if (!pending && this.armed.get(chatId) !== 'credit') {
      // A press with nothing parked means the surface's copy of the pause has
      // outlived the host's: say so with a fresh state.
      this.host.emitState(chatId);
      this.host.logger.info({ chatId }, 'resume-now with nothing parked — nothing to resume');
      return false;
    }
    this.disarm(chatId);
    this.host.forgetRefusal(chatId);
    this.host.owed.unpark(chatId);
    // The user is asserting the situation changed: the spent account is eligible again.
    this.host.accounts.forgetTried(chatId);
    this.host.accounts.allowAnyAccount(chatId);
    // Before the re-send: a send that re-acks a duplicate localId emits no state.
    if (pending) this.host.owed.markRetrying(chatId);
    this.host.emitState(chatId);
    if (!pending) return true;
    this.host.events.notice(chatId, 'Retrying now');
    this.host.refuseVisibly(
      chatId,
      this.host.owed.resend(chatId, pending, this.resumeLocalId('manual', chatId)),
    );
    return true;
  }

  private release(chatId: string, kind: 'acct' | 'rl'): Promise<void> | undefined {
    const pending = this.host.owed.parkedOnCredit(chatId)
      ? this.host.owed.parked(chatId)
      : undefined;
    if (!pending) return undefined;
    this.disarm(chatId);
    this.host.owed.unpark(chatId);
    // When credit came back somewhere, the accounts this chat already tried are a record of a situation that has ended.
    if (kind === 'acct') this.host.accounts.forgetTried(chatId);
    this.host.owed.markRetrying(chatId);
    this.host.emitState(chatId);
    this.host.events.notice(chatId, 'Usage limit lifted, retrying');
    return this.host.owed.resend(chatId, pending, this.resumeLocalId(kind, chatId));
  }

  private resumeLocalId(kind: 'manual' | 'acct' | 'rl', chatId: string): string {
    return `${kind}-resume-${chatId}-${this.host.now()}`;
  }

  /** What a parked chat waits for: its own recorded behaviour, else the current setting. */
  private limitNextOf(chatId: string): LimitNext {
    return this.host.owed.parked(chatId)?.limitNext ?? this.behaviour;
  }

  /**
   * Credit is back somewhere (spec/10 § Limits): `resume_at_reset` and
   * `other_account` parks are released; `ask` is offered Continue; `switch_provider`
   * is the user's choice. Returns how many chats are owed a turn and now in the line.
   */
  releaseAll(): number {
    let owed = 0;
    for (const chatId of this.host.owed.creditParks()) {
      if (!harnessTraitsForModel(this.host.chatState.get(chatId)?.model).rateLimitSweeps) continue;
      const next = this.limitNextOf(chatId);
      if (next === 'ask') {
        if (this.host.owed.offerCredit(chatId)) this.host.emitState(chatId);
        continue;
      }
      if (next === 'switch_provider') continue;
      owed += 1;
      this.enqueue(chatId, () => this.release(chatId, 'acct'));
    }
    return owed;
  }

  /**
   * After a restart, once the accounts are known: each park nothing would
   * otherwise wake is released when its behaviour lets the host and it may run
   * now; a park whose reset is still ahead has its reset re-armed.
   */
  releaseRestored(): { released: string[]; armed: string[] } {
    const released: string[] = [];
    const armed: string[] = [];
    const now = this.host.now();
    for (const chatId of this.host.owed.creditParks()) {
      if (this.armed.get(chatId) === 'credit' || this.host.isRunning(chatId)) continue;
      const next = this.limitNextOf(chatId);
      if (next === 'ask' || next === 'switch_provider') continue;
      const resetsAt = this.host.owed.parked(chatId)?.limit?.resetsAt;
      // Where the host can say whether any account it may use has credit it is
      // asked; where it cannot, the provider is: a refusal parks the turn again.
      const hasCredit =
        !harnessTraitsForModel(this.host.chatState.get(chatId)?.model).hostCreditAggregate ||
        this.host.hostOutOfCredit(chatId) !== true;
      if ((resetsAt !== undefined && resetsAt <= now) || hasCredit) {
        released.push(chatId);
        this.enqueue(chatId, () => this.release(chatId, 'acct'));
      } else if (resetsAt !== undefined) {
        armed.push(chatId);
        this.armReset(chatId, resetsAt);
        this.host.emitState(chatId);
      }
    }
    if (released.length + armed.length > 0) {
      this.host.logger.info(
        { released, armed },
        'resume: parks carried over a restart — released where they may run, reset re-armed where it is ahead',
      );
    }
    return { released, armed };
  }

  // -- the resume line ----------------------------------------------------------

  private arm(chatId: string, reason: Reason, delayMs: number, fn: () => void): void {
    this.armed.set(chatId, reason);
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
          timer = setTimeout(resolve, this.host.resumeAdmitTimeoutMs);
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
        if (this.host.owed.parkedOnCredit(head.chatId)) {
          this.line.unshift(head);
          this.host.logger.warn(
            { chatId: head.chatId, waiting: this.line.length },
            'resume: the first turn in line was refused by the provider again — holding the rest',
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
