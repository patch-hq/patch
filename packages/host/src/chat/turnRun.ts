import type {
  ChatErrorCode,
  ChatMessageEvent,
  NativeRef,
  RecoveryLine,
  StoppedBy,
  TurnOutcome,
  WireEvent,
} from '@patch/wire';
import { recoveryLabel } from '@patch/wire';
import type { ChatEvents, EmitContext } from './events.js';
import type { ForkRun, TurnRequest } from './turnRequest.js';

/** What a track's turn does to the chat around it. */
export interface TurnPolicy {
  /** Its events and its running and settled `chat.state` frames go out live; otherwise they are only logged. */
  broadcast: boolean;
  /** A usage limit parks it and an empty account fails it over; it takes a place in the resume line. */
  parks: boolean;
  /** A transient failure runs it again, up the retry ladder. */
  retries: boolean;
  /** It is owed to the chat across a restart. */
  durable: boolean;
  /** It is the chat's own turn: it takes the chat's queue and notes, and its start and end settle the chat (idle, closing words, title, todos, hooks, goal). */
  settlesChat: boolean;
}

export const MAIN_TRACK_POLICY: TurnPolicy = {
  broadcast: true,
  parks: true,
  retries: true,
  durable: true,
  settlesChat: true,
};

/** A side branch's turn: logged to its own track, owed and parked by nothing, and no business of the chat's. */
export const SIDE_TRACK_POLICY: TurnPolicy = {
  broadcast: false,
  parks: false,
  retries: true,
  durable: false,
  settlesChat: false,
};

/** `ChatEvents` for one turn: everything it emits lands on the turn's own track, with its harness message. */
export class TurnEvents {
  constructor(
    private readonly events: ChatEvents,
    private readonly run: TurnRun,
  ) {}

  nextSeq(): number {
    return this.events.nextSeq(this.run.chatId, this.run.ctx);
  }

  emit(event: WireEvent, o: { skipHistory?: boolean } = {}): void {
    this.events.emit(event, { ...o, ctx: this.run.ctx });
  }

  record(
    body: Parameters<ChatEvents['record']>[1],
    o: { seq?: number; sync?: boolean; nativeRef?: NativeRef } = {},
  ): boolean {
    const { branchId, turnId } = this.run;
    return this.events.record(
      this.run.chatId,
      body,
      {
        ...(branchId !== undefined ? { branchId } : {}),
        ...(turnId !== undefined ? { turnId } : {}),
        ...o,
      },
      this.run.track,
    );
  }

  /** A recovery line on this turn's track. */
  recovered(line: RecoveryLine): void {
    this.notice(recoveryLabel(line), { recovery: line });
  }

  notice(content: string, extra: Partial<ChatMessageEvent> = {}): void {
    this.events.notice(this.run.chatId, content, extra, this.run.ctx);
  }

  closeTurn(
    outcome: TurnOutcome,
    error: { code: ChatErrorCode; message: string } | undefined,
    stoppedBy?: StoppedBy,
  ): void {
    this.events.closeTurn(this.run.chatId, outcome, error, this.run.usage, stoppedBy, this.run.ctx);
  }
}

/** One turn from the moment it holds the chat to the moment it settles: what it is, and what it has seen so far. */
export class TurnRun {
  readonly abort = new AbortController();
  readonly policy: TurnPolicy;
  readonly events: TurnEvents;
  /** The prompt as the agent reads it; preflight may add to the request's. */
  prompt: string;
  /** The track this turn writes to, kept even if a fork makes another one active. */
  branchId: string | undefined;
  /** The id the log knows the turn by, once it has one. */
  turnId: string | undefined;
  /** The harness message being handled, while one is. */
  ref: NativeRef | undefined;
  /** Between holding the chat and the loop taking over, a throw is the starter's to clean up. */
  starting = false;
  startedAt = 0;
  /** The seq of the bubble the whole run belongs to; every rung of a retry points at it. */
  anchorSeq: number | undefined;
  /** The seq of this attempt's own user message. */
  userMessageSeq: number | undefined;
  assistantSeqBefore = -1;
  /** How the run closed on its own; a cause stated through the turn control overrides it. */
  naturalEnd: 'completed' | 'failed' | 'cut-off' = 'failed';
  error: { code: ChatErrorCode; message: string } | undefined;
  usage: Record<string, unknown> | undefined;
  /** A reply still streaming: the seq its first delta reserved, and what has arrived. */
  pendingDelta: { seq: number; text: string } | undefined;
  /** The provider's output for this run has shown it took the message (`providerAck.ts`). */
  acknowledged = false;
  /** Model output or a tool call has been seen. */
  didSomething = false;
  /** callId -> when the tool call began, for calls not yet returned. */
  readonly toolsInFlight = new Map<string, number>();

  constructor(
    readonly req: TurnRequest,
    events: ChatEvents,
  ) {
    this.prompt = req.message;
    this.policy = req.policy ?? MAIN_TRACK_POLICY;
    this.events = new TurnEvents(events, this);
  }

  get chatId(): string {
    return this.req.chatId;
  }

  /** The side branch it runs on; absent for the main track. */
  get track(): string | undefined {
    return this.req.track?.branchId;
  }

  get fork(): ForkRun | undefined {
    return this.req.fork;
  }

  get localId(): string | undefined {
    return this.req.localId;
  }

  get ctx(): EmitContext {
    return {
      ...(this.branchId !== undefined ? { branchId: this.branchId } : {}),
      ...(this.turnId !== undefined ? { turnId: this.turnId } : {}),
      ...(this.track !== undefined ? { track: this.track } : {}),
      ...(this.policy.broadcast ? {} : { quiet: true }),
      ...(this.ref !== undefined ? { ref: this.ref } : {}),
    };
  }
}
