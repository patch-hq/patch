import { DEFAULT_LIMIT_BEHAVIOUR, type LimitBehaviour } from '@patch/wire';
import type { LimitNext, TurnLimit } from '@patch/wire';
import { harnessTraitsForModel } from '../harnesses.js';
import type { ChatPart } from './context.js';
import { KeyedTimers } from './keyedTimers.js';

const RESUME_ADMIT_TIMEOUT_MS = 30_000;

export type ParkHost = ChatPart<
  'recovery' | 'accounts' | 'runs' | 'refusals' | 'startup',
  'accountService' | 'resumeAdmitTimeoutMs'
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

/**
 * Turns waiting out a usage limit: the one timer per chat and the staggered line
 * that releases parked chats. The owed record itself lives in `RecoveryOwner`;
 * this decides when it is sent again.
 */
export class ParkRegistry {
  private readonly timers = new KeyedTimers();
  private readonly armed = new Set<string>();
  private behaviour: LimitBehaviour = DEFAULT_LIMIT_BEHAVIOUR;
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

  /** Stalled on credit: parked for it, or its reset timer is armed. */
  waitingOnCredit(chatId: string): boolean {
    return this.host.recovery.parkedOnCredit(chatId) || this.armed.has(chatId);
  }

  /** The soonest reset still ahead among the credit parks' stated resets. */
  nextStatedReset(): number | undefined {
    const now = this.host.now();
    const ahead = this.host.recovery
      .creditParks()
      .map((id) => this.host.recovery.parked(id)?.limit?.resetsAt)
      .filter((t): t is number => t !== undefined && t > now);
    return ahead.length > 0 ? Math.min(...ahead) : undefined;
  }

  hasCreditParks(): boolean {
    return this.host.recovery.creditParks().length > 0;
  }

  /** Parked on credit with no reset timer armed and nothing running: after a restart, every credit park. */
  hasOrphanedCreditParks(): boolean {
    return this.host.recovery
      .creditParks()
      .some((id) => !this.armed.has(id) && !this.host.runs.has(id));
  }

  // -- parking ---------------------------------------------------------------

  /** Record a turn as owed while it waits, and write that to disk. */
  park(chatId: string, req: ParkRequest): void {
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
        waitingFor: 'credit',
        ...(req.limitNext !== undefined ? { limitNext: req.limitNext } : {}),
        ...(req.limit !== undefined ? { limit: req.limit } : {}),
      },
      req.resumeAt,
    );
  }

  /** Release a credit park through the resume line when its reset arrives. */
  armReset(chatId: string, at: number): void {
    this.host.recovery.setResumeAt(chatId, at);
    this.arm(chatId, at - this.host.now(), () =>
      this.enqueue(chatId, () => this.release(chatId, 'rl')),
    );
  }

  // -- ending a wait ----------------------------------------------------------

  /** Drop the timer; the owed record stays. */
  disarm(chatId: string): void {
    this.timers.clear(chatId);
    this.armed.delete(chatId);
  }

  /** A turn settled: the next failure starts from the first account. */
  settled(chatId: string): void {
    this.host.accounts.endAttempts(chatId);
    this.host.recovery.unpark(chatId);
  }

  /** A turn parked on a limit is still owed, and its timer would re-send it, un-archiving the chat. */
  clear(chatId: string): void {
    this.disarm(chatId);
    this.host.accounts.endAttempts(chatId);
  }

  dispose(): void {
    this.timers.dispose();
    this.armed.clear();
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
    const pending = this.host.recovery.parkedOnCredit(chatId)
      ? this.host.recovery.parked(chatId)
      : undefined;
    if (!pending && !this.armed.has(chatId)) {
      // A press with nothing parked means the surface's copy of the pause has
      // outlived the host's: say so with a fresh state.
      this.host.emitState(chatId);
      this.host.logger.info({ chatId }, 'resume-now with nothing parked — nothing to resume');
      return false;
    }
    this.disarm(chatId);
    this.host.refusals.forget(chatId);
    this.host.recovery.unpark(chatId);
    // The user is asserting the situation changed: the spent account is eligible again.
    this.host.accounts.forgetTried(chatId);
    this.host.accounts.allowAnyAccount(chatId);
    // Before the re-send: a send that re-acks a duplicate localId emits no state.
    if (pending) this.host.recovery.markSending(chatId);
    this.host.emitState(chatId);
    if (!pending) return true;
    this.host.recovery.announce(chatId, { kind: 'retrying', reason: 'manual' });
    this.host.startup.refuseVisibly(
      chatId,
      this.host.recovery.resend(chatId, pending, this.resumeLocalId('manual', chatId)),
    );
    return true;
  }

  private release(chatId: string, kind: 'acct' | 'rl'): Promise<void> | undefined {
    const pending = this.host.recovery.parkedOnCredit(chatId)
      ? this.host.recovery.parked(chatId)
      : undefined;
    if (!pending) return undefined;
    this.disarm(chatId);
    this.host.recovery.unpark(chatId);
    // When credit came back somewhere, the accounts this chat already tried are a record of a situation that has ended.
    if (kind === 'acct') this.host.accounts.forgetTried(chatId);
    this.host.recovery.markSending(chatId);
    this.host.emitState(chatId);
    this.host.recovery.announce(chatId, { kind: 'retrying', reason: 'limit_lifted' });
    return this.host.recovery.resend(chatId, pending, this.resumeLocalId(kind, chatId));
  }

  private resumeLocalId(kind: 'manual' | 'acct' | 'rl', chatId: string): string {
    return `${kind}-resume-${chatId}-${this.host.now()}`;
  }

  /** What a parked chat waits for: its own recorded behaviour, else the current setting. */
  private limitNextOf(chatId: string): LimitNext {
    return this.host.recovery.parked(chatId)?.limitNext ?? this.behaviour;
  }

  /**
   * Credit is back somewhere (spec/10 § Limits): `resume_at_reset` and
   * `other_account` parks are released; `ask` is offered Continue; `switch_provider`
   * is the user's choice. Returns how many chats are owed a turn and now in the line.
   */
  releaseAll(): number {
    let owed = 0;
    for (const chatId of this.host.recovery.creditParks()) {
      if (!harnessTraitsForModel(this.host.chatState.get(chatId)?.model).rateLimitSweeps) continue;
      const next = this.limitNextOf(chatId);
      if (next === 'ask') {
        if (this.host.recovery.offerCredit(chatId)) this.host.emitState(chatId);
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
    for (const chatId of this.host.recovery.creditParks()) {
      if (this.armed.has(chatId) || this.host.runs.has(chatId)) continue;
      const next = this.limitNextOf(chatId);
      if (next === 'ask' || next === 'switch_provider') continue;
      const resetsAt = this.host.recovery.parked(chatId)?.limit?.resetsAt;
      // Where the host can say whether any account it may use has credit it is
      // asked; where it cannot, the provider is: a refusal parks the turn again.
      const hasCredit =
        !harnessTraitsForModel(this.host.chatState.get(chatId)?.model).hostCreditAggregate ||
        this.host.opts.accountService.hostOutOfCredit(chatId) !== true;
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
        if (this.host.recovery.parkedOnCredit(head.chatId)) {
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
