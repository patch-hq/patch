// The sole owner of one chat's long-lived agent process.
//
//   closed → starting → busy ⇄ idle → closed
//
// A message is written to the ledger, then to the process; the process says
// when it starts it and when everything queued has been worked through. This
// class starts a process only when none is running, and only after the last
// one's `exited`, so two never overlap. It owns the one idle deadline: an hour
// after going idle the session closes, and the next message starts it again.

import type {
  ProviderSession,
  SendMode,
  SessionEvent,
  SessionFailure,
  SessionMessage,
} from '../providers/session.js';
import type { Ledger, LedgerEntry, TurnMeta } from './ledger.js';
import { messageUuid } from './ledger.js';
import { specHash, type SessionSpec } from './spec.js';

export type SessionState = 'closed' | 'starting' | 'busy' | 'idle';

export type CloseReason =
  | 'idle'
  | 'archive'
  | 'snooze'
  | 'delete'
  | 'settings'
  | 'memory'
  | 'update'
  | 'token'
  | 'account'
  | 'log'
  | 'failed'
  | 'shutdown';

/** After this long idle the process is closed. */
export const IDLE_CLOSE_MS = 60 * 60 * 1000;
/** A credential this close to expiring is not carried into another stretch of work. */
export const TOKEN_EXPIRY_MARGIN_MS = 15 * 60 * 1000;
/** Output kept on disk for one process; past this a settled session closes so the next starts a fresh log. */
export const MAX_OUTPUT_BYTES = 50 * 1024 * 1024;
/** Unexpected exits in a row with no message started in between, before the owner is told instead. */
const MAX_FUTILE_RESTARTS = 2;

export interface StartedProcess {
  provider: ProviderSession;
  /** What the process was started with; the session id is filled in once the provider names it. */
  spec: SessionSpec;
  /** When the credential the process was started with stops working. */
  credentialExpiresAt?: number | undefined;
}

/** What the session tells its owner. */
export interface SessionObserver {
  /** The agent began this message. */
  started(entry: LedgerEntry): void;
  /** What the agent said. */
  output(output: unknown): void;
  /** Everything handed over has been worked through; the one place the chat is settled. */
  settle(): void;
  /** The process went before finishing these started messages. */
  cutOff(entries: LedgerEntry[]): void;
  /** The provider reported a failure; the process is closed and the owner decides what it means. */
  failed(failure: SessionFailure): void;
  /** The process kept dying before starting anything: these messages are kept, not run, until the owner delivers them again. */
  gaveUp(entries: LedgerEntry[], exit: { code: number | null; signal: string | null }): void;
  requiresAction(): void;
  /** The process could not be started: the messages that asked for it are withdrawn and the owner says why. */
  startFailed(entries: LedgerEntry[], error: Error): void;
}

export interface ChatSessionDeps {
  chatId: string;
  ledger: Ledger;
  /** Start the process. Called only with no process running. */
  start(): Promise<StartedProcess>;
  /** What a process must have been started with to be given this message. */
  wantedSpec(entry: LedgerEntry): SessionSpec;
  /** Whether the chat's log already holds this localId. */
  inLog(localId: string): boolean;
  observer: SessionObserver;
  now(): number;
  idleCloseMs?: number;
}

export class ChatSession {
  private current: StartedProcess | undefined;
  private status: SessionState = 'closed';
  private idleTimer: NodeJS.Timeout | undefined;
  private exitWaiters: (() => void)[] = [];
  private closing: CloseReason | undefined;
  private pendingClose: CloseReason | undefined;
  private futileExits = 0;
  private startedSinceLaunch = false;
  private launching: Promise<void> | undefined;
  private readonly stateListeners: ((state: SessionState) => void)[] = [];

  constructor(private readonly deps: ChatSessionDeps) {}

  get state(): SessionState {
    return this.status;
  }

  onStateChange(listener: (state: SessionState) => void): void {
    this.stateListeners.push(listener);
  }

  /** Write a message down. A localId already held is not run again. Call `deliverOwed` to give it to the agent. */
  accept(
    input: { localId: string; content: string; images?: SessionMessage['images'] },
    mode: SendMode = 'normal',
    turn: TurnMeta = {},
  ): 'accepted' | 'duplicate' {
    const { ledger } = this.deps;
    if (this.deps.inLog(input.localId) || ledger.has(input.localId)) return 'duplicate';
    ledger.accept({ ...input, uuid: messageUuid(input.localId), mode }, turn);
    this.futileExits = 0;
    return 'accepted';
  }

  async send(
    input: { localId: string; content: string; images?: SessionMessage['images'] },
    mode: SendMode = 'normal',
    turn: TurnMeta = {},
  ): Promise<'accepted' | 'duplicate'> {
    const result = this.accept(input, mode, turn);
    if (result === 'accepted') await this.deliverOwed();
    return result;
  }

  /** Withdraw a message the agent has not started. */
  async cancel(localId: string): Promise<boolean> {
    const entry = this.deps.ledger.in('accepted', 'handed').find((e) => e.localId === localId);
    if (entry === undefined) return false;
    if (entry.state === 'handed') {
      if (this.current === undefined || !(await this.current.provider.cancel(entry.uuid)))
        return false;
    }
    this.deps.ledger.advance(entry.uuid, 'cancelled');
    return true;
  }

  /** Stop everything: messages not yet started are withdrawn, and the running turn is interrupted. */
  async stop(): Promise<void> {
    for (const entry of this.deps.ledger.in('accepted', 'handed')) await this.cancel(entry.localId);
    await this.current?.provider.stop();
  }

  async close(reason: CloseReason): Promise<void> {
    this.clearIdleTimer();
    if (this.launching !== undefined) await this.launching;
    if (this.current === undefined) return;
    this.closing = reason;
    const gone = this.untilExited();
    this.current.provider.close();
    await gone;
  }

  /** Close once the agent next settles; at once if it already has. */
  async closeWhenIdle(reason: CloseReason): Promise<void> {
    if (this.status === 'busy' || this.status === 'starting') this.pendingClose = reason;
    else await this.close(reason);
  }

  /**
   * Pick up after a host restart. With the previous host's process still running it is taken over, and
   * anything written down but never handed to it is handed over now. Without one, what it had not
   * started is sent to a new process and what it had started is reported cut off.
   */
  async resume(survivor: StartedProcess | undefined): Promise<void> {
    if (survivor !== undefined) {
      this.attach(survivor);
      const busy = this.deps.ledger.in('handed', 'started', 'accepted').length > 0;
      this.setState(busy ? 'busy' : 'idle');
      this.flush();
      return;
    }
    this.cutOffStarted();
    this.deps.ledger.requeueHanded();
    if (this.deps.ledger.in('accepted').length > 0) await this.deliverOwed();
  }

  /** Give the agent every message written down for it that it does not yet have. */
  async deliverOwed(): Promise<void> {
    for (;;) {
      if (this.closing !== undefined) await this.untilExited();
      while (this.launching !== undefined) await this.launching;
      if (this.current === undefined) break;
      if (!this.staleFor(this.current)) {
        this.flush();
        return;
      }
      // Started with something the next message needs different: it waits for a settle and a new process.
      await this.closeWhenIdle('settings');
      if (this.current !== undefined) await this.untilExited();
    }
    if (this.deps.ledger.in('accepted').length === 0) return;
    this.launching = this.launch().finally(() => {
      this.launching = undefined;
    });
    await this.launching;
  }

  /** The next message owed needs a process started differently from this one. */
  private staleFor(proc: StartedProcess): boolean {
    const [next] = this.deps.ledger.in('accepted');
    return next !== undefined && specHash(this.deps.wantedSpec(next)) !== specHash(proc.spec);
  }

  private async launch(): Promise<void> {
    this.setState('starting');
    this.startedSinceLaunch = false;
    let started: StartedProcess;
    try {
      started = await this.deps.start();
    } catch (err) {
      this.setState('closed');
      const asked = this.deps.ledger.in('accepted');
      for (const e of asked) this.deps.ledger.advance(e.uuid, 'cancelled');
      this.deps.observer.startFailed(asked, err instanceof Error ? err : new Error(String(err)));
      return;
    }
    this.attach(started);
    this.flush();
  }

  private attach(started: StartedProcess): void {
    this.current = started;
    started.provider.onEvent((event) => this.onEvent(started, event));
  }

  /** Hand over what is owed, in order, up to the first message that needs a differently started process. */
  private flush(): void {
    const proc = this.current!;
    const owed = this.deps.ledger.in('accepted');
    let handed = 0;
    for (const entry of owed) {
      if (specHash(this.deps.wantedSpec(entry)) !== specHash(proc.spec)) break;
      proc.provider.send(entry);
      this.deps.ledger.advance(entry.uuid, 'handed');
      handed++;
    }
    if (handed > 0) this.setState('busy');
  }

  private onEvent(from: StartedProcess, event: SessionEvent): void {
    if (from !== this.current) return;
    const { ledger, observer } = this.deps;
    switch (event.type) {
      case 'busy':
        this.setState('busy');
        break;
      case 'started': {
        const entry = ledger.advance(event.uuid, 'started');
        this.startedSinceLaunch = true;
        this.futileExits = 0;
        if (entry !== undefined) observer.started(entry);
        break;
      }
      case 'completed':
        ledger.advance(event.uuid, 'completed');
        break;
      case 'cancelled':
        ledger.advance(event.uuid, 'cancelled');
        break;
      case 'output':
        observer.output(event.output);
        break;
      case 'requiresAction':
        observer.requiresAction();
        break;
      case 'failed':
        // Nothing more is written to a process that has failed; the owner says what happens next.
        this.closing ??= 'failed';
        observer.failed(event.failure);
        from.provider.close();
        break;
      case 'idle':
        // A message handed over as the agent finished is still to be run: the idle that follows it is the real one.
        if (!ledger.unsettled) this.settle(from);
        break;
      case 'exited':
        this.onExit(event);
        break;
    }
  }

  private settle(from: StartedProcess): void {
    this.setState('idle');
    // Recorded first: a crash during the steps after it leaves them undone, not run twice.
    from.provider.markSettled();
    this.deps.observer.settle();
    const reason = this.closeReasonAtSettle(from);
    if (reason !== undefined) void this.close(reason);
    else this.armIdleTimer();
  }

  private closeReasonAtSettle(from: StartedProcess): CloseReason | undefined {
    if (this.pendingClose !== undefined) return this.pendingClose;
    if (
      from.credentialExpiresAt !== undefined &&
      from.credentialExpiresAt - this.deps.now() < TOKEN_EXPIRY_MARGIN_MS
    )
      return 'token';
    if (from.provider.outputBytes() > MAX_OUTPUT_BYTES) return 'log';
    return undefined;
  }

  private onExit(exit: { code: number | null; signal: string | null }): void {
    const { ledger } = this.deps;
    const requested = this.closing !== undefined && this.closing !== 'failed';
    const failed = this.closing === 'failed';
    this.current = undefined;
    this.closing = undefined;
    this.pendingClose = undefined;
    this.clearIdleTimer();
    ledger.requeueHanded();
    this.setState('closed');
    for (const w of this.exitWaiters.splice(0)) w();
    if (requested) return;
    this.cutOffStarted();
    if (failed) return;
    if (!this.startedSinceLaunch) this.futileExits++;
    const owed = ledger.in('accepted');
    if (owed.length === 0) return;
    if (this.futileExits < MAX_FUTILE_RESTARTS) void this.deliverOwed();
    else this.deps.observer.gaveUp(owed, exit);
  }

  /** Messages the agent had started that its process did not finish: withdrawn, and the owner told. */
  private cutOffStarted(): void {
    const cutOff = this.deps.ledger.in('started');
    if (cutOff.length === 0) return;
    for (const e of cutOff) this.deps.ledger.advance(e.uuid, 'cancelled');
    this.deps.observer.cutOff(cutOff);
  }

  private untilExited(): Promise<void> {
    return new Promise((resolve) => this.exitWaiters.push(resolve));
  }

  private setState(next: SessionState): void {
    if (this.status === next) return;
    this.status = next;
    if (next !== 'idle') this.clearIdleTimer();
    for (const l of this.stateListeners) l(next);
  }

  private armIdleTimer(): void {
    this.clearIdleTimer();
    this.idleTimer = setTimeout(
      () => void this.close('idle'),
      this.deps.idleCloseMs ?? IDLE_CLOSE_MS,
    );
    this.idleTimer.unref();
  }

  private clearIdleTimer(): void {
    if (this.idleTimer !== undefined) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }
}
