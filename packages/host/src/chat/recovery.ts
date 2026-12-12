// The one owner of owed turns (spec/12 § Continue). `settle` sends only what a person sent
// (a turn the provider never took, once) or what a person pressed Continue for; a limit's
// stated reset releases a parked turn the same way. A turn that died is never sent again.

import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import { CONTINUE_TEXT, modelHasCapability } from '@patch/wire';
import type { PendingTurn } from '../restartResume.js';

export type { PendingTurn };

/** Where a chat's owed turn is. A chat with no entry has nothing owed beyond what is running. */
export type OwedState =
  /** The turn is accepted or being sent again and has not started: owed, with its head kept on disk. */
  | { kind: 'sending'; head?: PendingTurn }
  | {
      kind: 'parked';
      /** What the park keeps on disk: the turn, the limit it met and what releases it. */
      turn: PendingTurn;
      /** ms-epoch a timer will release it; absent while it waits for the user or for credit. */
      resumeAt?: number;
      /** Credit has been seen since the turn stopped for credit: Continue is offered. */
      creditReturned?: boolean;
    };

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
  /** A released park goes ahead of what was typed while it waited. */
  ahead?: boolean;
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
  ahead?: boolean;
}

export interface RecoveryHost {
  readonly logger: Pick<Logger, 'info' | 'warn' | 'error'>;
  send(req: SendRequest): Promise<void>;
  /** Write the chat's owed list to disk. */
  persist(chatId: string): void;
  /** The session the chat would resume. */
  currentSessionId(chatId: string): string | undefined;
  model(chatId: string): string | undefined;
  /** A visible failure: the turn cannot be carried on. */
  cannotContinue(chatId: string, message: string): void;
  /** The chat's previous host left a turn that start-up has not yet decided about. */
  restartPending(chatId: string): boolean;
}

export class RecoveryOwner {
  private readonly states = new Map<string, OwedState>();
  /** Chats holding a turn they have accepted and not yet started. */
  private readonly accepted = new Set<string>();
  /** `deliverDrawn` by `chatId\0localId`, from `send` to the turn's run. */
  private readonly drawn = new Map<string, number>();

  constructor(private readonly host: RecoveryHost) {}

  // -- state ---------------------------------------------------------------

  state(chatId: string): OwedState | undefined {
    return this.states.get(chatId);
  }

  /**
   * The turn is being carried on, or the restart that may carry it on has not decided yet.
   * Nothing may call a turn gone while this holds: only the owner knows whether it survived.
   */
  recovering(chatId: string): boolean {
    return this.parked(chatId) !== undefined || this.host.restartPending(chatId);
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
    return s?.kind === 'parked' && s.turn.waitingFor !== 'connection';
  }

  parkedOnConnection(chatId: string): boolean {
    const s = this.states.get(chatId);
    return s?.kind === 'parked' && s.turn.waitingFor === 'connection';
  }

  /** Every chat parked on credit. */
  creditParks(): string[] {
    return [...this.states.keys()].filter((id) => this.parkedOnCredit(id));
  }

  /** Every chat waiting for its provider to be reachable. */
  connectionParks(): string[] {
    return [...this.states.keys()].filter((id) => this.parkedOnConnection(id));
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
    if (s?.kind !== 'parked' || s.creditReturned) return false;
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

  /** A pause is lifted and its turn is about to start: owed work, never idle, until it runs. */
  markSending(chatId: string): void {
    this.hold(chatId);
  }

  /** Put a park back after a restart; its record is already on disk. */
  restoreParked(chatId: string, turn: PendingTurn): void {
    this.states.set(chatId, { kind: 'parked', turn });
  }

  park(chatId: string, turn: PendingTurn, resumeAt?: number): void {
    this.states.set(chatId, {
      kind: 'parked',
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

  // -- the one entry --------------------------------------------------------

  /**
   * A turn is owed and its attempt is over: the original is delivered when the
   * provider's own record shows it never took it, and otherwise one visible
   * Continue carries it on. Returns what the send is doing, or undefined when
   * nothing can be sent.
   */
  settle(chatId: string, turn: OwedTurnInput): Promise<void> | undefined {
    const common = {
      chatId,
      ...(turn.origin ? { origin: turn.origin } : {}),
      ...(turn.fork ? { fork: turn.fork } : {}),
      ...(turn.jobTrigger ? { jobTrigger: turn.jobTrigger } : {}),
      ...(turn.goalTrigger ? { goalTrigger: turn.goalTrigger } : {}),
      ...(turn.ahead ? { ahead: true } : {}),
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
    return this.go(chatId, { ...common, message: CONTINUE_TEXT, localId: randomUUID() }, turn.head);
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
  private hold(chatId: string, head?: PendingTurn): void {
    const s = this.states.get(chatId);
    if (s !== undefined && s.kind !== 'sending') return;
    const kept = head ?? s?.head;
    this.states.set(chatId, {
      kind: 'sending',
      ...(kept ? { head: kept } : {}),
    });
    if (head) this.host.persist(chatId);
  }

  /** Send a turn on, owed until it runs; if it cannot be started it is no longer owed. */
  private go(chatId: string, req: SendRequest, head?: PendingTurn): Promise<void> {
    this.hold(chatId, head);
    return this.host.send(req).catch((err: unknown) => {
      if (this.states.get(chatId)?.kind === 'sending') this.states.delete(chatId);
      throw err;
    });
  }

  // -- Continue -----------------------------------------------------------------

  /**
   * Continue (`chat.continue_request`): the one way a failed turn carries on, as one
   * visible message through `settle`. The caller says the chat is eligible; a second
   * press finds the chat already carrying on and does nothing. Not awaited: a send
   * settles when the whole turn does.
   */
  continue(chatId: string): Promise<boolean> {
    if (this.isSending(chatId)) {
      this.host.logger.info({ chatId }, 'continue: already carrying on; ignored');
      return Promise.resolve(false);
    }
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
