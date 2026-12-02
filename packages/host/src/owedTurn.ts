// The one owner of "a turn was cut off" (spec/12 § Continue, plan decisions 22
// and 25). Every cause that leaves a turn owed — a restart, the host sleeping,
// a session aborting, an account failing over, a transient error, a limit or
// credit release — calls `settle`, and it has only two outcomes: the chat waits
// visibly (Interrupted), or the turn carries on through one visible Continue.
// The original prompt is never sent again, except in the one explicit branch
// where the provider's own record shows it never received the turn.

import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import { CONTINUE_TEXT, modelHasCapability } from '@patch/wire';
import type { PendingTurn } from './restartResume.js';

export type { PendingTurn };

export type OwedCause = 'restart' | 'sleep' | 'abort' | 'failover' | 'error' | 'limit' | 'credit';

/** Where a chat's owed turn is. A chat with no entry has nothing owed beyond what is running. */
export type OwedState =
  | { kind: 'reattached' }
  | { kind: 'parked'; reason: 'credit' | 'retry'; turn: PendingTurn }
  | { kind: 'interrupted' };

/** What the provider's own record says about a turn already drawn at `anchorSeq`. */
export type ProviderRecord =
  /** Nothing the provider produced follows the turn's message: it never took it. */
  | { received: false }
  /** The provider produced output for it, in this session. */
  | { received: true; sessionId: string | undefined };

export interface OwedTurnInput {
  /** The message the turn was sent with. Only the never-received branch ever sends it again. */
  prompt: string;
  /** The seq of the turn's message in the record; absent when it was never drawn. */
  anchorSeq?: number;
  /** The id the never-received branch delivers it under. */
  localId: string;
  /** The restart's own re-delivery of an id already in the chat's history. */
  redeliver?: boolean;
  origin?: PendingTurn['origin'];
  fork?: PendingTurn['fork'];
  jobTrigger?: PendingTurn['jobTrigger'];
  /** The turn was parked after the provider refused it (a retry or a credit wait): a restart found it so. */
  refused?: boolean;
  /** A restart cut this turn off with the machine: it waits rather than runs. */
  cutOff?: boolean;
  /** The head of a restart's owed list, kept on disk until the run records itself. */
  head?: PendingTurn;
}

export interface SendRequest {
  chatId: string;
  message: string;
  localId: string;
  redeliver?: boolean;
  origin?: PendingTurn['origin'];
  fork?: PendingTurn['fork'];
  jobTrigger?: PendingTurn['jobTrigger'];
  retryOfSeq?: number;
  deliverDrawn?: number;
}

export interface OwedTurnHost {
  readonly logger: Pick<Logger, 'info' | 'warn' | 'error'>;
  send(req: SendRequest): Promise<void>;
  /** Write the chat's owed list to disk. */
  persist(chatId: string): void;
  emitState(chatId: string): void;
  /** Record the inline "Turn interrupted" line, once. */
  recordInterruption(chatId: string): void;
  /** Persist or clear the cut-off fact beside the chat's other facts. */
  setInterruptedFact(chatId: string, interrupted: boolean): void;
  /** What the provider produced after the turn drawn at `anchorSeq`. */
  providerRecord(chatId: string, anchorSeq: number): ProviderRecord;
  /** The session the chat would resume. */
  currentSessionId(chatId: string): string | undefined;
  model(chatId: string): string | undefined;
  /** A visible failure: the turn cannot be carried on. */
  cannotContinue(chatId: string, message: string): void;
  /** The chat's last turn failed and nothing is running. */
  lastTurnFailed(chatId: string): boolean;
  /** Whether a background child nobody watches was cut off (continued at once). */
  isUnattendedChild(chatId: string): boolean;
}

export class OwedTurns {
  private readonly states = new Map<string, OwedState>();
  /** `deliverDrawn` by `chatId\0localId`, from `send` to the turn's run. */
  private readonly drawn = new Map<string, number>();
  /** The head turn a restart put back, until the run records itself as running. */
  private readonly headOwed = new Map<string, PendingTurn>();

  constructor(private readonly host: OwedTurnHost) {}

  // -- state ---------------------------------------------------------------

  state(chatId: string): OwedState | undefined {
    return this.states.get(chatId);
  }

  isInterrupted(chatId: string): boolean {
    return this.states.get(chatId)?.kind === 'interrupted';
  }

  /** Reattached or parked: the host still holds a turn for this chat. */
  isOwed(chatId: string): boolean {
    const s = this.states.get(chatId)?.kind;
    return s === 'reattached' || s === 'parked';
  }

  parked(chatId: string): PendingTurn | undefined {
    const s = this.states.get(chatId);
    return s?.kind === 'parked' ? s.turn : undefined;
  }

  parkedOnCredit(chatId: string): boolean {
    const s = this.states.get(chatId);
    return s?.kind === 'parked' && s.reason === 'credit';
  }

  anyParkedOnCredit(): boolean {
    for (const s of this.states.values()) {
      if (s.kind === 'parked' && s.reason === 'credit') return true;
    }
    return false;
  }

  /** The owed head to keep on disk while a restart's re-send has not started running. */
  headOwedTurn(chatId: string): PendingTurn | undefined {
    return this.headOwed.get(chatId);
  }

  /** Put a park back after a restart; its record is already on disk. */
  restoreParked(chatId: string, reason: 'credit' | 'retry', turn: PendingTurn): void {
    this.states.set(chatId, { kind: 'parked', reason, turn });
  }

  park(chatId: string, reason: 'credit' | 'retry', turn: PendingTurn): void {
    this.states.set(chatId, { kind: 'parked', reason, turn });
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
    this.headOwed.delete(chatId);
  }

  /** The chat's pump finished: nothing is being re-sent for it any more. */
  pumpEnded(chatId: string): void {
    if (this.states.get(chatId)?.kind === 'reattached') this.states.delete(chatId);
    this.headOwed.delete(chatId);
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

  // -- the one entry --------------------------------------------------------

  /**
   * A turn is owed and its attempt is over. Either the chat waits (Interrupted),
   * or the turn carries on: through one visible Continue when the provider took
   * it, and only when the provider's own record shows it never did is the
   * original delivered once more, without a second entry. Returns what the send
   * is doing, or undefined when the chat waits.
   */
  settle(chatId: string, cause: OwedCause, turn: OwedTurnInput): Promise<void> | undefined {
    // A turn the record never drew (no message of it is in the log) was not cut
    // off mid-way: the provider was never given it, so it is delivered below.
    if (turn.cutOff && turn.anchorSeq !== undefined) {
      this.markInterrupted(chatId);
      return undefined;
    }
    if (turn.head) this.holdHead(chatId, turn.head);
    const common = {
      chatId,
      ...(turn.origin ? { origin: turn.origin } : {}),
      ...(turn.fork ? { fork: turn.fork } : {}),
      ...(turn.jobTrigger ? { jobTrigger: turn.jobTrigger } : {}),
    };

    // Never drawn: this is the turn's first delivery, not a re-send.
    if (turn.anchorSeq === undefined) {
      return this.host.send({
        ...common,
        message: turn.prompt,
        localId: turn.localId,
        ...(turn.redeliver ? { redeliver: true } : {}),
      });
    }

    const record = this.host.providerRecord(chatId, turn.anchorSeq);
    // The original is only ever sent again when the provider is known not to
    // have it: it answered with an error, the turn was parked for one, or the
    // caller proves from the runner's own record that the prompt was never
    // written (`refused`). A process that died with the host (a restart) or a
    // machine that slept with the turn in flight may well have had it, and a
    // prompt that went to the provider once is not sent twice (spec/12 § Continue).
    const refused =
      turn.refused === true ||
      cause === 'error' ||
      cause === 'limit' ||
      cause === 'abort' ||
      cause === 'failover' ||
      cause === 'credit';
    if (!record.received && refused) {
      // The explicit never-received branch: nothing the provider produced
      // follows the message, so it was refused or lost before the provider
      // took it. Delivered once, under the entry already in the record.
      this.host.logger.info(
        { chatId, cause, anchorSeq: turn.anchorSeq },
        'owed turn: the provider never took it — delivering it once, without a second entry',
      );
      return this.host.send({
        ...common,
        message: turn.prompt,
        localId: turn.localId,
        deliverDrawn: turn.anchorSeq,
        ...(turn.redeliver ? { redeliver: true } : {}),
      });
    }

    const model = this.host.model(chatId);
    const resumes = modelHasCapability(model, 'resume');
    const current = this.host.currentSessionId(chatId);
    // With nothing of the turn in the record there is no session of its to compare: the
    // chat's current one is the only place it can be.
    if (resumes && (current === undefined || (record.received && record.sessionId !== current))) {
      // What the provider holds of this turn lives in a session the chat no
      // longer has. Nothing can carry it on, and nothing is sent in its place.
      this.host.logger.warn(
        { chatId, cause, turnSession: (record.received ? record.sessionId : undefined) ?? null },
        "owed turn: the provider's session for it is gone — not sent again",
      );
      this.host.cannotContinue(
        chatId,
        "This turn can't be continued: the provider no longer has its session.",
      );
      return undefined;
    }
    this.host.logger.info(
      { chatId, cause, resumes },
      'owed turn: the provider has it — continuing with one visible message',
    );
    return this.host.send({ ...common, message: CONTINUE_TEXT, localId: randomUUID() });
  }

  /** A restart's turn whose runner survived: sent on verbatim, it reattaches by its id. */
  reattach(
    chatId: string,
    turn: PendingTurn,
    localId: string,
    index: number,
    send: Omit<SendRequest, 'chatId' | 'localId'>,
  ): Promise<void> {
    this.states.set(chatId, { kind: 'reattached' });
    if (index === 0) this.holdHead(chatId, turn);
    return this.host.send({ ...send, chatId, localId, redeliver: true });
  }

  /**
   * A message the host has just accepted and is about to start: owed from this
   * moment, on disk before the server is told it was taken, so a host killed
   * before the turn starts finds it and delivers it.
   */
  holdAccepted(chatId: string, turn: PendingTurn): void {
    this.headOwed.set(chatId, turn);
    this.host.persist(chatId);
  }

  private holdHead(chatId: string, head: PendingTurn): void {
    if (this.states.get(chatId)?.kind !== 'reattached') {
      this.states.set(chatId, { kind: 'reattached' });
    }
    this.headOwed.set(chatId, head);
    this.host.persist(chatId);
  }

  // -- Interrupted and Continue ---------------------------------------------

  /** The chat's last turn died with its machine: said once, kept across restarts, reported as a fact. */
  markInterrupted(chatId: string): void {
    if (this.isInterrupted(chatId)) return;
    this.states.set(chatId, { kind: 'interrupted' });
    this.host.setInterruptedFact(chatId, true);
    this.host.recordInterruption(chatId);
    this.host.emitState(chatId);
    this.host.logger.info({ chatId }, 'owed turn: cut off; the chat is interrupted');
    if (this.host.isUnattendedChild(chatId)) void this.continueInterrupted(chatId);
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
   * Continue (`chat.continue_request`): the one way a cut-off turn carries on.
   * A chat that is not waiting is left alone. Not awaited: a send settles when
   * the whole turn does.
   */
  continueInterrupted(chatId: string): Promise<boolean> {
    if (!this.isInterrupted(chatId)) {
      this.host.logger.info({ chatId }, 'continue: the chat is not interrupted; ignored');
      return Promise.resolve(false);
    }
    return this.sendContinue(chatId);
  }

  /** Continue for a chat whose last turn failed (the error row): the same one message. */
  continueFailed(chatId: string): Promise<boolean> {
    if (!this.host.lastTurnFailed(chatId)) {
      this.host.logger.info({ chatId }, 'continue: the chat has no failed turn; ignored');
      return Promise.resolve(false);
    }
    return this.sendContinue(chatId);
  }

  private sendContinue(chatId: string): Promise<boolean> {
    void this.host
      .send({ chatId, message: CONTINUE_TEXT, localId: randomUUID() })
      .catch((err: unknown) => {
        const reason = err instanceof Error ? err.message : String(err);
        this.host.logger.error({ chatId, err }, 'continue: the turn could not be started');
        this.host.cannotContinue(chatId, `Continue could not start the turn: ${reason}`);
      });
    return Promise.resolve(true);
  }
}
