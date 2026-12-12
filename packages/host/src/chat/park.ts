import { DEFAULT_LIMIT_BEHAVIOUR, type LimitBehaviour } from '@patch/wire';
import type { LimitNext, TurnLimit } from '@patch/wire';
import { harnessTraitsForModel } from '../harnesses.js';
import type { ChatPart } from './context.js';
import { KeyedTimers } from './keyedTimers.js';

const RESUME_ADMIT_TIMEOUT_MS = 30_000;
/** The first look for a provider that could not be reached; each look after waits twice as long, up to the cap. */
const CONNECTION_LOOK_MS = 5_000;
const CONNECTION_LOOK_MAX_MS = 60_000;
const CONNECTION_LOOK = '\0connection';

export type ParkHost = ChatPart<
  'recovery' | 'accounts' | 'runs' | 'refusals' | 'startup',
  'resumeAdmitTimeoutMs' | 'providerReachable'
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
  private connectionLookMs = CONNECTION_LOOK_MS;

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

  /** The turn's provider could not be reached: it waits for the connection, then goes through the resume line. */
  parkOnConnection(chatId: string, req: ParkRequest): void {
    this.park(chatId, req, 'connection');
    this.awaitConnection();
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
    ms = CONNECTION_LOOK_MS,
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
            Math.min(ms * 2, CONNECTION_LOOK_MAX_MS),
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

  /** Something says the network may be back (the host's own link returned): look now. */
  lookForConnection(): void {
    if (this.host.recovery.connectionParks().length === 0) return;
    this.connectionLookMs = CONNECTION_LOOK_MS;
    this.timers.clear(CONNECTION_LOOK);
    void this.look();
  }

  private awaitConnection(): void {
    if (this.timers.has(CONNECTION_LOOK) || this.host.recovery.connectionParks().length === 0)
      return;
    this.timers.set(CONNECTION_LOOK, this.connectionLookMs, () => void this.look());
  }

  /** Release every waiting chat whose provider answers; the rest wait for the next, later look. */
  private async look(): Promise<void> {
    const waiting = this.host.recovery.connectionParks();
    const byOrigin = new Map<string, string[]>();
    for (const chatId of waiting) {
      const origin = harnessTraitsForModel(this.host.chatState.get(chatId)?.model).apiOrigin!;
      byOrigin.set(origin, [...(byOrigin.get(origin) ?? []), chatId]);
    }
    let stillWaiting = false;
    for (const [origin, chatIds] of byOrigin) {
      if (await this.host.opts.providerReachable(origin)) {
        this.host.logger.info(
          { origin, chats: chatIds.length },
          'provider reachable again: resuming the turns that waited for it',
        );
        for (const chatId of chatIds) this.enqueue(chatId, () => this.release(chatId));
      } else stillWaiting = true;
    }
    // A chat released into a provider that is only overloaded parks again, so the wait lengthens either way;
    // a turn that settles, or the link returning, starts it afresh.
    this.connectionLookMs = Math.min(this.connectionLookMs * 2, CONNECTION_LOOK_MAX_MS);
    if (stillWaiting) this.awaitConnection();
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
    this.armed.delete(chatId);
  }

  /** A turn settled: the next failure starts from the first account. */
  settled(chatId: string): void {
    this.connectionLookMs = CONNECTION_LOOK_MS;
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
    const pending = this.host.recovery.parked(chatId);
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
    this.awaitConnection();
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
