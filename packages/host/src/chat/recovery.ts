// The one owner of "a turn was cut off" (spec/12 § Continue, plan decisions 22
// and 25). Everything that leaves a turn owed — a restart, an account failing over,
// a transient error, a limit or credit release, and Continue itself — calls `settle`, and it has only two outcomes: the chat waits
// visibly (Interrupted), or the turn carries on through one visible Continue.
// The original prompt is never sent again, except in the one explicit branch
// where the provider's own records show it never took the turn.

import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import { CONTINUE_TEXT, modelHasCapability, type RecoveryLine } from '@patch/wire';
import { backoffMs } from '../errorClass.js';
import { isOverloadedError } from '../limitFailure.js';
import type { PendingTurn } from '../restartResume.js';

export type { PendingTurn };

/**
 * Backoff ladder for a turn that died on a generic SDK error, in ms. Its length IS the
 * retry ceiling. A delegated child has a parent waiting on it and nobody watching it, so it
 * keeps retrying through a long host-wide fault.
 */
const SDK_RETRY_BACKOFF_MS = [10_000, 30_000, 90_000];
const SUBAGENT_RETRY_BACKOFF_MS = [...SDK_RETRY_BACKOFF_MS, 300_000, 900_000, 1_800_000, 3_600_000];

/** The next step of a failed turn's retry ladder. */
export interface Rung {
  attempt: number;
  delayMs: number;
  line: RecoveryLine;
}

/** Where a chat's owed turn is. A chat with no entry has nothing owed beyond what is running. */
export type OwedState =
  /** The turn is accepted or being sent again and has not started: owed, with its head kept on disk. */
  | { kind: 'sending'; head?: PendingTurn; retrying?: boolean }
  | {
      kind: 'parked';
      reason: 'credit' | 'retry';
      /** What the park keeps on disk: the turn, and for a credit wait the limit it met and what releases it. */
      turn: PendingTurn;
      /** ms-epoch a timer will release it; absent while it waits for the user or for credit. */
      resumeAt?: number;
      /** Credit has been seen since the turn stopped for credit: Continue is offered. */
      creditReturned?: boolean;
    }
  | { kind: 'interrupted' };

export interface OwedTurnInput {
  /** The message the turn was sent with. Only the never-received branch ever sends it again. */
  prompt: string;
  /** The seq of the turn's message in the record; absent when it was never drawn. */
  anchorSeq?: number;
  /** The id the never-received branch delivers it under. */
  localId: string;
  origin?: PendingTurn['origin'];
  fork?: PendingTurn['fork'];
  jobTrigger?: PendingTurn['jobTrigger'];
  goalTrigger?: PendingTurn['goalTrigger'];
  /** The provider's records show it took the message (`providerAck.ts`): the turn is carried on, not sent again. */
  taken?: boolean;
  /** The turn is a retry going round again: the chat reads retrying until it runs. */
  retrying?: boolean;
  /** A restart cut this turn off with the machine: it waits rather than runs. */
  cutOff?: boolean;
  /** The head of a restart's owed list, kept on disk until the run records itself. */
  head?: PendingTurn;
}

export interface SendRequest {
  chatId: string;
  message: string;
  localId: string;
  origin?: PendingTurn['origin'];
  fork?: PendingTurn['fork'];
  jobTrigger?: PendingTurn['jobTrigger'];
  goalTrigger?: PendingTurn['goalTrigger'];
  retryOfSeq?: number;
  deliverDrawn?: number;
}

export interface RecoveryHost {
  readonly logger: Pick<Logger, 'info' | 'warn' | 'error'>;
  send(req: SendRequest): Promise<void>;
  /** Write the chat's owed list to disk. */
  persist(chatId: string): void;
  emitState(chatId: string): void;
  /** Write a recovery line into the chat's record. */
  announce(chatId: string, line: RecoveryLine): void;
  /** The seq the chat's log drew the turn sent under `localId` at. */
  drawnSeqOf(chatId: string, localId: string): number | undefined;
  /** Persist or clear the cut-off fact beside the chat's other facts. */
  setInterruptedFact(chatId: string, interrupted: boolean): void;
  /** The session the chat would resume. */
  currentSessionId(chatId: string): string | undefined;
  model(chatId: string): string | undefined;
  /** A visible failure: the turn cannot be carried on. */
  cannotContinue(chatId: string, message: string): void;
  /**
   * Whether the chat is an agent's background child nobody watches: its parent is waiting
   * on it, so when it is cut off it is continued at once, whatever the user's
   * automatic-continue setting (spec/12 § Continue).
   */
  isUnattendedChild(chatId: string): boolean;
  /** The chat's previous host left a turn that start-up has not yet decided about. */
  restartPending(chatId: string): boolean;
  /** Whether the chat is a delegated agent, which retries on a longer ladder. */
  isDelegate(chatId: string): boolean;
}

export class RecoveryOwner {
  private readonly states = new Map<string, OwedState>();
  /** Chats holding a turn they have accepted and not yet started. */
  private readonly accepted = new Set<string>();
  /** `deliverDrawn` by `chatId\0localId`, from `send` to the turn's run. */
  private readonly drawn = new Map<string, number>();

  /** Rungs taken, per turn (a chat, or one of its side branches): a stated overload counts apart from other errors. */
  private readonly sdkAttempts = new Map<string, number>();
  private readonly overloadAttempts = new Map<string, number>();

  constructor(private readonly host: RecoveryHost) {}

  // -- the retry ladder -----------------------------------------------------

  /**
   * The next rung of the ladder for the failing turn on `key`, counted per key. Absent once
   * the ladder is spent. A 529 backs off from 5 s to a 60 s cap for as long as the provider
   * stays overloaded; every other error is on the ladder (spec/12).
   */
  nextRung(chatId: string, key: string, errMsg: string): Rung | undefined {
    const overloaded = isOverloadedError(errMsg);
    const ladder = this.host.isDelegate(chatId) ? SUBAGENT_RETRY_BACKOFF_MS : SDK_RETRY_BACKOFF_MS;
    const counts = overloaded ? this.overloadAttempts : this.sdkAttempts;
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
    const line: RecoveryLine = overloaded
      ? { kind: 'retrying', reason: 'overloaded', attempt }
      : { kind: 'retrying', reason: 'error', attempt, of: ladder.length };
    this.host.logger.warn(
      { chatId, key, attempt, delayMs, err: errMsg },
      'sdk error: scheduling retry',
    );
    return { attempt, delayMs, line };
  }

  /** The turn on `key` got through, or a person sent a new message: its next failure starts from the first rung. */
  endRetries(key: string): void {
    this.sdkAttempts.delete(key);
    this.overloadAttempts.delete(key);
  }

  dispose(): void {
    this.sdkAttempts.clear();
    this.overloadAttempts.clear();
  }

  // -- state ---------------------------------------------------------------

  state(chatId: string): OwedState | undefined {
    return this.states.get(chatId);
  }

  isInterrupted(chatId: string): boolean {
    return this.states.get(chatId)?.kind === 'interrupted';
  }

  /**
   * The turn is being carried on, or the restart that may carry it on has not decided yet.
   * Nothing may call a turn gone while this holds: only the owner knows whether it survived.
   */
  recovering(chatId: string): boolean {
    return this.parkedOnCredit(chatId) || this.retrying(chatId) || this.host.restartPending(chatId);
  }

  /** Sending or parked: the host still holds a turn for this chat. */
  isOwed(chatId: string): boolean {
    const s = this.states.get(chatId)?.kind;
    return s === 'sending' || s === 'parked';
  }

  parked(chatId: string): PendingTurn | undefined {
    const s = this.states.get(chatId);
    return s?.kind === 'parked' ? s.turn : undefined;
  }

  parkedOnCredit(chatId: string): boolean {
    const s = this.states.get(chatId);
    return s?.kind === 'parked' && s.reason === 'credit';
  }

  /** Every chat parked on credit. */
  creditParks(): string[] {
    return [...this.states].flatMap(([id, s]) =>
      s.kind === 'parked' && s.reason === 'credit' ? [id] : [],
    );
  }

  /** The park's release time, and whether credit has since come back. */
  parkState(chatId: string): { resumeAt?: number; creditReturned?: boolean } {
    const s = this.states.get(chatId);
    return s?.kind === 'parked'
      ? {
          ...(s.resumeAt !== undefined ? { resumeAt: s.resumeAt } : {}),
          ...(s.creditReturned ? { creditReturned: true } : {}),
        }
      : {};
  }

  /** Arm (or clear, with undefined) when the parked turn is released. */
  setResumeAt(chatId: string, at: number | undefined): void {
    const s = this.states.get(chatId);
    if (s?.kind !== 'parked') return;
    if (at === undefined) delete s.resumeAt;
    else s.resumeAt = at;
  }

  /** Credit is back for a chat parked on credit; false when it was told already or is not parked. */
  offerCredit(chatId: string): boolean {
    const s = this.states.get(chatId);
    if (s?.kind !== 'parked' || s.reason !== 'credit' || s.creditReturned) return false;
    s.creditReturned = true;
    return true;
  }

  /** The owed head to keep on disk while its turn has not started running. */
  headOwedTurn(chatId: string): PendingTurn | undefined {
    const s = this.states.get(chatId);
    return s?.kind === 'sending' ? s.head : undefined;
  }

  /** A turn is accepted and not yet running: the chat is owed work from now. */
  accept(chatId: string): void {
    this.accepted.add(chatId);
  }

  /** A turn is accepted or being sent again and has not started. */
  isSending(chatId: string): boolean {
    return this.accepted.has(chatId) || this.states.get(chatId)?.kind === 'sending';
  }

  /** The chat's owed turn is a retry: parked waiting for one, or lifted and about to run again. */
  retrying(chatId: string): boolean {
    const s = this.states.get(chatId);
    return s?.kind === 'parked'
      ? s.turn.waitingFor === 'retry'
      : s?.kind === 'sending' && s.retrying === true;
  }

  /** When the retry fires, once it is timed. */
  retryAt(chatId: string): number | undefined {
    const s = this.states.get(chatId);
    return s?.kind === 'parked' && s.turn.waitingFor === 'retry' ? s.resumeAt : undefined;
  }

  /** A pause is lifted and its turn is about to start: owed work, never idle, until it runs. */
  markRetrying(chatId: string): void {
    this.hold(chatId, undefined, true);
  }

  /** Put a park back after a restart; its record is already on disk. */
  restoreParked(chatId: string, reason: 'credit' | 'retry', turn: PendingTurn): void {
    this.states.set(chatId, { kind: 'parked', reason, turn });
  }

  park(chatId: string, reason: 'credit' | 'retry', turn: PendingTurn, resumeAt?: number): void {
    this.states.set(chatId, {
      kind: 'parked',
      reason,
      turn,
      ...(resumeAt !== undefined ? { resumeAt } : {}),
    });
    this.host.persist(chatId);
  }

  /** The park is over: the turn is about to be sent on, or dropped. */
  unpark(chatId: string): boolean {
    if (this.states.get(chatId)?.kind !== 'parked') return false;
    this.states.delete(chatId);
    this.host.persist(chatId);
    return true;
  }

  /** Forget a park without touching disk (the host is shutting down; disk is how the next host finds it). */
  forgetParks(): void {
    for (const [chatId, s] of this.states) if (s.kind === 'parked') this.states.delete(chatId);
  }

  /** The turn is now recorded as running. */
  turnStarted(chatId: string): void {
    this.pumpEnded(chatId);
  }

  /** The chat's pump finished, or its turn started: nothing is being sent for it any more. */
  pumpEnded(chatId: string): void {
    this.accepted.delete(chatId);
    if (this.states.get(chatId)?.kind === 'sending') this.states.delete(chatId);
  }

  // -- deliveries of a turn already in the record ---------------------------

  noteDrawn(chatId: string, localId: string, seq: number): void {
    this.drawn.set(`${chatId}\u0000${localId}`, seq);
  }

  takeDrawn(chatId: string, localId: string | undefined): number | undefined {
    if (localId === undefined) return undefined;
    const key = `${chatId}\u0000${localId}`;
    const seq = this.drawn.get(key);
    this.drawn.delete(key);
    return seq;
  }

  isDrawn(chatId: string, localId: string | undefined): boolean {
    return localId !== undefined && this.drawn.has(`${chatId}\u0000${localId}`);
  }

  /**
   * Send a parked or restart-found turn again under a fresh `localId`, as the
   * same turn it was: its bubble, origin, fork and job trigger carry over.
   * `extra` overrides what a restart knows better than the record.
   */
  resend(
    chatId: string,
    turn: PendingTurn,
    localId: string,
    extra: Partial<OwedTurnInput> = {},
  ): Promise<void> | undefined {
    return this.settle(chatId, {
      prompt: turn.message,
      localId,
      ...(turn.taken ? { taken: true } : {}),
      ...(turn.retryOfSeq !== undefined ? { anchorSeq: turn.retryOfSeq } : {}),
      ...(turn.origin ? { origin: turn.origin } : {}),
      ...(turn.fork ? { fork: turn.fork } : {}),
      ...(turn.jobTrigger ? { jobTrigger: turn.jobTrigger } : {}),
      ...(turn.goalTrigger ? { goalTrigger: turn.goalTrigger } : {}),
      ...extra,
    });
  }

  announce(chatId: string, line: RecoveryLine): void {
    this.host.announce(chatId, line);
  }

  /**
   * A restart found this turn owed and its runner gone. A turn that was waiting on a retry
   * says so; the rest is `settle`'s to decide from the log and the provider's records.
   */
  restarted(
    chatId: string,
    turn: PendingTurn,
    localId: string,
    place: { cutOff: boolean; taken: boolean },
  ): Promise<void> | undefined {
    if (turn.waitingFor === 'retry') this.announce(chatId, { kind: 'retrying', reason: 'restart' });
    const anchorSeq = turn.retryOfSeq ?? this.host.drawnSeqOf(chatId, localId);
    return this.resend(chatId, turn, localId, {
      taken: place.taken,
      ...(turn.waitingFor === 'retry' ? { retrying: true } : {}),
      ...(anchorSeq !== undefined ? { anchorSeq } : {}),
      ...(place.cutOff ? { cutOff: true } : {}),
      head: turn,
    });
  }

  // -- the one entry --------------------------------------------------------

  /**
   * A turn is owed and its attempt is over. Either the chat waits (Interrupted),
   * or the turn carries on: through one visible Continue when the provider took
   * it, and only when the provider's own record shows it never did is the
   * original delivered once more, without a second entry. Returns what the send
   * is doing, or undefined when the chat waits.
   */
  settle(chatId: string, turn: OwedTurnInput): Promise<void> | undefined {
    // A turn the record never drew (no message of it is in the log) was not cut
    // off mid-way: the provider was never given it, so it is delivered below.
    if (turn.cutOff && turn.anchorSeq !== undefined) {
      this.markInterrupted(chatId);
      return undefined;
    }
    const common = {
      chatId,
      ...(turn.origin ? { origin: turn.origin } : {}),
      ...(turn.fork ? { fork: turn.fork } : {}),
      ...(turn.jobTrigger ? { jobTrigger: turn.jobTrigger } : {}),
      ...(turn.goalTrigger ? { goalTrigger: turn.goalTrigger } : {}),
    };

    // Never drawn: this is the turn's first delivery, not a re-send.
    if (turn.anchorSeq === undefined) {
      return this.go(
        chatId,
        {
          ...common,
          message: turn.prompt,
          localId: turn.localId,
        },
        turn.head,
        turn.retrying,
      );
    }

    // The original is only sent again when the provider's records show it never took it.
    if (!turn.taken) {
      this.host.logger.info(
        { chatId, anchorSeq: turn.anchorSeq },
        'owed turn: the provider never took it — delivering it once, without a second entry',
      );
      return this.go(
        chatId,
        {
          ...common,
          message: turn.prompt,
          localId: turn.localId,
          deliverDrawn: turn.anchorSeq,
        },
        turn.head,
        turn.retrying,
      );
    }

    const resumes = modelHasCapability(this.host.model(chatId), 'resume');
    if (resumes && this.host.currentSessionId(chatId) === undefined) {
      // What the provider holds of this turn lives in a session the chat no
      // longer has. Nothing can carry it on, and nothing is sent in its place.
      this.host.logger.warn(
        { chatId },
        "owed turn: the provider's session for it is gone — not sent again",
      );
      this.host.cannotContinue(
        chatId,
        "This turn can't be continued: the provider no longer has its session.",
      );
      return undefined;
    }
    this.host.logger.info(
      { chatId, resumes },
      'owed turn: the provider has it — continuing with one visible message',
    );
    return this.go(
      chatId,
      { ...common, message: CONTINUE_TEXT, localId: randomUUID() },
      turn.head,
      turn.retrying,
    );
  }

  /** A restart's turn whose runner survived: sent on verbatim, it reattaches by its id. */
  reattach(
    chatId: string,
    turn: PendingTurn,
    localId: string,
    send: Omit<SendRequest, 'chatId' | 'localId'>,
  ): Promise<void> {
    return this.go(chatId, { ...send, chatId, localId }, turn);
  }

  /**
   * A message the host has just accepted and is about to start: owed from this
   * moment, on disk before the server is told it was taken, so a host killed
   * before the turn starts finds it and delivers it.
   */
  holdAccepted(chatId: string, turn: PendingTurn): void {
    this.hold(chatId, turn);
  }

  /** The turn is owed until it runs: `head` is kept on disk so a restart finds it. */
  private hold(chatId: string, head?: PendingTurn, retrying?: boolean): void {
    const s = this.states.get(chatId);
    if (s !== undefined && s.kind !== 'sending') return;
    const kept = head ?? s?.head;
    this.states.set(chatId, {
      kind: 'sending',
      ...(kept ? { head: kept } : {}),
      ...(retrying || s?.retrying ? { retrying: true } : {}),
    });
    if (head) this.host.persist(chatId);
  }

  /** Send a turn on, owed until it runs; if it cannot be started it is no longer owed. */
  private go(
    chatId: string,
    req: SendRequest,
    head?: PendingTurn,
    retrying?: boolean,
  ): Promise<void> {
    this.hold(chatId, head, retrying);
    return this.host.send(req).catch((err: unknown) => {
      if (this.states.get(chatId)?.kind === 'sending') this.states.delete(chatId);
      throw err;
    });
  }

  // -- Interrupted and Continue ---------------------------------------------

  /** The chat's last turn died with its machine: said once, kept across restarts, reported as a fact. */
  markInterrupted(chatId: string): void {
    if (this.isInterrupted(chatId)) return;
    this.states.set(chatId, { kind: 'interrupted' });
    this.host.setInterruptedFact(chatId, true);
    this.host.announce(chatId, { kind: 'interrupted' });
    this.host.emitState(chatId);
    this.host.logger.info({ chatId }, 'owed turn: cut off; the chat is interrupted');
    if (this.host.isUnattendedChild(chatId)) void this.continue(chatId);
  }

  /** A start-up that finds a chat already flagged interrupted by an earlier host. */
  restoreInterrupted(chatId: string): void {
    this.states.set(chatId, { kind: 'interrupted' });
    this.host.emitState(chatId);
  }

  clearInterrupted(chatId: string): void {
    if (!this.isInterrupted(chatId)) return;
    this.states.delete(chatId);
    this.host.setInterruptedFact(chatId, false);
  }

  /**
   * Continue (`chat.continue_request`): the one way a cut-off or failed turn carries
   * on, as one visible message through `settle`. The caller says the chat is
   * eligible. Taking it ends the cut-off state in the same step it starts the send,
   * so any other Continue (pressed, or automatic) finds the chat already carrying
   * on and does nothing. Not awaited: a send settles when the whole turn does.
   */
  continue(chatId: string): Promise<boolean> {
    if (this.isSending(chatId)) {
      this.host.logger.info({ chatId }, 'continue: already carrying on; ignored');
      return Promise.resolve(false);
    }
    this.clearInterrupted(chatId);
    void this.settle(chatId, { prompt: CONTINUE_TEXT, localId: randomUUID() })?.catch(
      (err: unknown) => {
        const reason = err instanceof Error ? err.message : String(err);
        this.host.logger.error({ chatId, err }, 'continue: the turn could not be started');
        this.host.cannotContinue(chatId, `Continue could not start the turn: ${reason}`);
      },
    );
    return Promise.resolve(true);
  }
}
