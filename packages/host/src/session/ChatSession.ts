// The sole owner of one chat's long-lived agent process.
//
//   closed → starting → busy ⇄ idle → closed
//
// A message is written to the ledger, then to the process; the process says
// when it starts it and when everything queued has been worked through. This
// class starts a process only when none is running, and only after the last
// one's `exited`, so two never overlap. It owns the one idle deadline: an hour
// after going idle the session closes, and the next message starts it again.

import { prefixKeepingCommandFirst } from '../leadCommand.js';
import { isProcessLost } from '../providers/session.js';
import type {
  LiveSettings,
  ProviderSession,
  SendMode,
  SessionEvent,
  SessionFailure,
  SessionMessage,
} from '../providers/session.js';
import type { Ledger, LedgerEntry, TurnMeta } from './ledger.js';
import { messageUuid } from './ledger.js';
import { specHash, type SessionSpec } from './spec.js';
import { andThen, type MaybeAsync } from './maybeAsync.js';
import { backoffMs, RETRY_POLICY } from '../retryPolicy.js';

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
  | 'machine'
  | 'failed'
  | 'stop'
  | 'shutdown';

/** After this long idle the process is closed. */
export const IDLE_CLOSE_MS = 60 * 60 * 1000;
/** A hidden chat is background work nobody is watching (a job's run): its process goes soon after it finishes, and a later message resumes the session. */
export const HIDDEN_IDLE_CLOSE_MS = 2 * 60 * 1000;
/** A credential this close to expiring is not carried into another stretch of work. */
export const TOKEN_EXPIRY_MARGIN_MS = 15 * 60 * 1000;
/** Output kept on disk for one process; past this a settled session closes so the next starts a fresh log. */
export const MAX_OUTPUT_BYTES = 50 * 1024 * 1024;
/** Unexpected exits in a row with no message finished in between, before the owner is told instead: work that kills its process every time is not carried on for ever. */
/** A stop the agent has not answered by now ends its process instead: Stop always ends the turn. */
export const STOP_GRACE_MS = 15_000;
const MAX_FUTILE_RESTARTS = RETRY_POLICY.broken.tries;

export interface StartedProcess {
  provider: ProviderSession;
  /** What the process was started with; the session id is filled in once the provider names it. */
  spec: SessionSpec;
  /** The settings the process runs under that can change without a new one. */
  live: LiveSettings;
  /** When the credential the process was started with stops working. */
  credentialExpiresAt?: number | undefined;
}

/** What the session tells its owner. */
export interface SessionObserver {
  /** The agent began this message. */
  started(entry: LedgerEntry): void;
  /** What the agent said. */
  output(output: unknown): MaybeAsync<void>;
  /** Everything handed over has been worked through; the one place the chat is settled. */
  settle(): MaybeAsync<void>;
  /** The process went before finishing these started messages: the turn it was in ends quietly, and they are owed again. */
  cutOff(entries: LedgerEntry[]): MaybeAsync<void>;
  /** The runner a previous host left could not be reached; said once, loudly, before its work is carried on without it. */
  survivorLost?(error: Error): void;
  /** The provider reported a failure; the process is closed and the owner decides what it means. */
  /** True when the failure parked the chat: what is still owed waits for the park to lift. */
  failed(failure: SessionFailure): MaybeAsync<boolean>;
  /** The process kept dying before starting anything: these messages are kept, not run, until the owner delivers them again. */
  gaveUp(
    entries: LedgerEntry[],
    exit: { code: number | null; signal: string | null; detail?: string },
  ): void;
  requiresAction(): void;
  /** The process could not be started: the messages that asked for it are withdrawn and the owner says why. */
  startFailed(entries: LedgerEntry[], error: Error): void;
}

export interface ChatSessionDeps {
  chatId: string;
  ledger: Ledger;
  /** Start the process. Called only with no process running; `abort` is fired by a stop that comes before it is up. */
  start(abort: AbortController): Promise<StartedProcess>;
  /** The live-changeable settings the chat wants now. */
  wantedLive(): LiveSettings;
  /** What a process must have been started with to be given this message. */
  wantedSpec(entry: LedgerEntry): SessionSpec;
  /** Whether the chat's log already holds this localId. */
  inLog(localId: string): boolean;
  observer: SessionObserver;
  now(): number;
  /** How long to wait before starting the process again after the `n`th unexpected exit in a row; the retry policy's own unless a test says. */
  restartDelayMs?(n: number): number;
  /** How long a stop waits for the agent to say it is idle before the process is ended instead. */
  stopGraceMs?: number;
  /** Whether a person is in this chat, so the settled process is worth keeping for their next message; a machine-only chat closes as soon as it settles. */
  keepWarm(): boolean;
  idleCloseMs?: number | (() => number);
}

export class ChatSession {
  private current: StartedProcess | undefined;
  private status: SessionState = 'closed';
  private idleTimer: NodeJS.Timeout | undefined;
  private exitWaiters: (() => void)[] = [];
  private closing: CloseReason | undefined;
  private pendingClose: CloseReason | undefined;
  private futileExits = 0;
  private restartTimer: NodeJS.Timeout | undefined;
  private launching: Promise<void> | undefined;
  private parked = false;
  private pending: Promise<void> | undefined;
  private launchAbort: AbortController | undefined;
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
    if (input.content.trim() === '' && !input.images?.length)
      throw new Error(`message ${input.localId} is empty: an empty message is never sent`);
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

  /** Where a message stands: not begun by the agent, begun or over, or never held. */
  standing(localId: string): 'waiting' | 'delivered' | 'unknown' {
    const { ledger } = this.deps;
    if (ledger.in('accepted', 'handed').some((e) => e.localId === localId)) return 'waiting';
    return ledger.has(localId) || this.deps.inLog(localId) ? 'delivered' : 'unknown';
  }

  /** The ledger's entry for a message the agent has not begun. */
  waitingEntry(localId: string): LedgerEntry | undefined {
    return this.deps.ledger.in('accepted', 'handed').find((e) => e.localId === localId);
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

  /**
   * Change what a waiting message says, keeping its place: it and what is waiting behind it are taken back from the
   * agent and handed again in order. False when the agent has begun it.
   */
  async edit(localId: string, content: string, asked?: TurnMeta['asked']): Promise<boolean> {
    const { ledger } = this.deps;
    const waiting = ledger.in('accepted', 'handed');
    const behind = waiting.slice(waiting.findIndex((e) => e.localId === localId));
    const target = behind[0];
    if (target === undefined || target.localId !== localId) return false;
    const handed = behind.filter((e) => e.state === 'handed');
    const taken: LedgerEntry[] = [];
    for (const entry of handed) {
      if (this.current === undefined || !(await this.current.provider.cancel(entry.uuid))) break;
      taken.push(entry);
    }
    ledger.requeueHanded(taken);
    const edited = taken.length === handed.length;
    if (edited) ledger.rewrite(target.uuid, content, asked);
    await this.deliverOwed();
    return edited;
  }

  /** End the turn running now; what was handed behind it runs next. */
  async interrupt(): Promise<void> {
    await this.current?.provider.interrupt();
  }

  /** Stop everything: messages not yet started are withdrawn, and the running turn is interrupted. Returns the ones withdrawn. */
  async stop(): Promise<LedgerEntry[]> {
    this.clearRestartTimer();
    this.launchAbort?.abort();
    const withdrawn: LedgerEntry[] = [];
    for (const entry of this.deps.ledger.in('accepted', 'handed')) {
      if (await this.cancel(entry.localId)) withdrawn.push(entry);
    }
    await this.stopCurrent();
    return withdrawn;
  }

  /** Ask the agent to stop and be idle; one that does not answer, or whose process is no longer there, is ended. */
  private async stopCurrent(): Promise<void> {
    const proc = this.current;
    if (proc === undefined) return;
    const grace = this.deps.stopGraceMs ?? STOP_GRACE_MS;
    const answered = await this.within(
      grace,
      proc.provider.stop().then(
        () => true,
        () => false,
      ),
    );
    if (answered === true) return;
    // Nothing came back: the agent is stuck, or what it ran in is gone. Its process is ended, which ends its turn.
    if (this.current === proc) await this.endProcess(proc, 'stop', grace);
  }

  /** End the process; one that will not report its exit is taken as gone after `grace`. */
  private async endProcess(
    proc: StartedProcess,
    reason: CloseReason,
    grace: number,
  ): Promise<void> {
    this.closing = reason;
    const gone = this.untilExited();
    try {
      proc.provider.close();
    } catch {
      // A process that cannot be told to close is gone already; its exit is taken below.
    }
    if (
      (await this.within(
        grace,
        gone.then(() => true),
      )) === true
    )
      return;
    if (this.current === proc) await this.onExit({ code: null, signal: 'SIGKILL' });
  }

  private within<T>(ms: number, p: Promise<T>): Promise<T | undefined> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(undefined), ms);
      timer.unref();
      void p.then(
        (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        () => {
          clearTimeout(timer);
          resolve(undefined);
        },
      );
    });
  }

  async close(reason: CloseReason): Promise<void> {
    this.clearIdleTimer();
    this.clearRestartTimer();
    if (this.launching !== undefined) await this.launching;
    if (this.current === undefined) return;
    this.closing = reason;
    const gone = this.untilExited();
    this.current.provider.close();
    await gone;
  }

  /** The provider named the session the process is on: a later message resumes that one, not another. */
  continuesSession(sessionId: string): void {
    if (this.current !== undefined)
      this.current.spec = { ...this.current.spec, resumeSessionId: sessionId };
  }

  /** Whether a message is written down that the agent has not finished with. */
  owes(): boolean {
    return this.deps.ledger.in('accepted', 'handed', 'started').length > 0;
  }

  /** A person's message written down that the agent has not begun. */
  personWaits(): boolean {
    return this.deps.ledger.in('accepted', 'handed').some((e) => e.turn.origin !== 'machine');
  }

  /** The messages the agent began and has not finished. */
  startedEntries(): LedgerEntry[] {
    return this.deps.ledger.in('started');
  }

  /** Close once the agent next settles; at once if it already has. */
  async closeWhenIdle(reason: CloseReason): Promise<void> {
    if (this.status === 'busy' || this.status === 'starting') this.pendingClose = reason;
    else await this.close(reason);
  }

  /**
   * Pick up after a host restart. With the previous host's process still running it is taken over, and
   * anything written down but never handed to it is handed over now. Without one, what it had not
   * started is sent to a new process, and what it had started is continued on the provider's session; a
   * provider that never named one holds nothing of it, so it is sent again.
   */
  async resume(survivor: StartedProcess | undefined): Promise<void> {
    if (survivor !== undefined) {
      this.attach(survivor);
      const busy = this.deps.ledger.in('handed', 'started', 'accepted').length > 0;
      this.setState(busy ? 'busy' : 'idle');
      // An idle process taken over for a chat no person is in is closed now, as at settle.
      if (!busy && !this.deps.keepWarm()) {
        void this.close('machine');
        return;
      }
      if (!busy) this.armIdleTimer();
      this.flush();
      return;
    }
    const { handed, started } = this.deps.ledger.takeInherited();
    this.carryOn(started, handed);
    if (this.deps.ledger.in('accepted').length > 0) await this.deliverOwed();
  }

  /**
   * Take over the process a previous host left, started by `start`. Anything sent while that is in hand waits for it
   * and is handed to the process it attaches, never to a second one started beside it.
   */
  async takeOver(start: () => Promise<StartedProcess>): Promise<void> {
    let lost = false;
    this.launching = start()
      .then(
        (survivor) => this.resume(survivor),
        (error: unknown) => {
          // The runner went between being seen and being reached: its work is carried on as if it had never been there.
          lost = true;
          this.deps.observer.survivorLost?.(
            error instanceof Error ? error : new Error(String(error)),
          );
        },
      )
      .finally(() => {
        this.launching = undefined;
      });
    await this.launching;
    if (lost) await this.resume(undefined);
  }

  /** Give the agent every message written down for it that it does not yet have. */
  async deliverOwed(): Promise<void> {
    this.clearRestartTimer();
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
    return next !== undefined && this.needsOther(next, proc);
  }

  private needsOther(entry: LedgerEntry, proc: StartedProcess): boolean {
    return specHash(this.deps.wantedSpec(entry)) !== specHash(proc.spec);
  }

  private async launch(): Promise<void> {
    this.setState('starting');
    let started: StartedProcess;
    const abort = (this.launchAbort = new AbortController());
    try {
      started = await this.deps.start(abort);
    } catch (err) {
      this.setState('closed');
      const asked = this.deps.ledger.in('accepted');
      for (const e of asked) this.deps.ledger.advance(e.uuid, 'cancelled');
      this.deps.observer.startFailed(asked, err instanceof Error ? err : new Error(String(err)));
      return;
    }
    this.launchAbort = undefined;
    this.attach(started);
    this.flush(true);
    // A stop that came while the process was starting withdrew what it was started for: it has nothing to do.
    if (this.status === 'starting') await this.settle(started);
  }

  private attach(started: StartedProcess): void {
    this.current = started;
    started.provider.onEvent((event) => this.onEvent(started, event));
  }

  /**
   * Hand over what is owed, in order, up to the first message that needs a differently started process.
   * The message a process was started for is always its first.
   */
  private flush(launched = false): void {
    const proc = this.current!;
    const owed = this.deps.ledger.in('accepted');
    if (owed.length > 0) this.applyLive(proc);
    let handed = 0;
    for (const entry of owed) {
      if (!(launched && handed === 0) && this.needsOther(entry, proc)) break;
      if (this.mustHold(entry, proc)) break;
      const working = this.deps.ledger.in('handed', 'started').length > 0;
      const said = (working ? entry.turn.whileWorking : entry.turn.whenIdle) ?? '';
      const after = entry.turn.after ?? '';
      proc.provider.send(
        said === '' && after === ''
          ? entry
          : { ...entry, content: prefixKeepingCommandFirst(said, entry.content) + after },
      );
      this.deps.ledger.advance(entry.uuid, 'handed');
      handed++;
    }
    if (handed > 0) this.setState('busy');
  }

  /** The agent is working on something and cannot take this message into it: it waits in the ledger for the agent to be idle. */
  private mustHold(entry: LedgerEntry, proc: StartedProcess): boolean {
    if (entry.mode === 'now' || this.deps.ledger.in('handed', 'started').length === 0) return false;
    const { takes } = proc.provider;
    return !takes.steer || (entry.mode === 'afterTurn' && !takes.afterTurn);
  }

  /** A model or permission mode changed since the process last heard of it: it is told before the next message. */
  private applyLive(proc: StartedProcess): void {
    const want = this.deps.wantedLive();
    const changed: LiveSettings = {
      ...(want.model !== undefined && want.model !== proc.live.model ? { model: want.model } : {}),
      ...(want.permissionMode !== undefined && want.permissionMode !== proc.live.permissionMode
        ? { permissionMode: want.permissionMode }
        : {}),
    };
    if (Object.keys(changed).length === 0) return;
    proc.live = { ...proc.live, ...changed };
    proc.provider.settings(changed).catch((error: unknown) => {
      this.onEvent(proc, {
        type: 'failed',
        failure: {
          error: error instanceof Error ? error : new Error(String(error)),
          startedUuids: [],
        },
      });
    });
  }

  /** One event at a time, in the order they came: the owner's step on one can take time, and the next waits for it. */
  private onEvent(from: StartedProcess, event: SessionEvent): Promise<void> | undefined {
    const step = (): MaybeAsync<void> => this.handle(from, event);
    const result = this.pending === undefined ? step() : this.pending.then(step);
    if (!(result instanceof Promise)) return undefined;
    const mine = result.finally(() => {
      if (this.pending === mine) this.pending = undefined;
    });
    this.pending = mine;
    // A step of the owner that threw is not swallowed: it surfaces as an unhandled rejection.
    void mine;
    // Said back to a provider that waits to be heard before it speaks again (the fakes in tests).
    return mine;
  }

  private handle(from: StartedProcess, event: SessionEvent): MaybeAsync<void> {
    if (from !== this.current) return;
    const { ledger, observer } = this.deps;
    switch (event.type) {
      case 'busy':
        this.setState('busy');
        break;
      case 'started': {
        const entry = ledger.advance(event.uuid, 'started');
        if (entry !== undefined) observer.started(entry);
        break;
      }
      case 'completed':
        ledger.advance(event.uuid, 'completed');
        this.futileExits = 0;
        break;
      case 'cancelled':
        ledger.advance(event.uuid, 'cancelled');
        break;
      case 'output':
        return observer.output(event.output);
      case 'requiresAction':
        observer.requiresAction();
        break;
      case 'failed':
        if (isProcessLost(event.failure.error)) {
          // Only the process went: its exit, which follows, carries what it had begun on to a new one.
          this.closing ??= 'failed';
          from.provider.close();
          break;
        }
        // What it had started is what failed; the owner is told once, and what was only handed over goes to the next process.
        for (const uuid of event.failure.startedUuids) ledger.advance(uuid, 'cancelled');
        this.closing ??= 'failed';
        return andThen(observer.failed(event.failure), (parked) => {
          this.parked = parked;
          from.provider.close();
        });
      case 'idle':
        // A message handed over as the agent finished is still to be run: the idle that follows it is the real one.
        if (ledger.unsettled) break;
        // What the agent could not take while it worked goes in now; the chat settles when nothing is left.
        this.flush();
        if (!ledger.unsettled) return this.settle(from);
        break;
      case 'exited':
        return this.onExit(event);
    }
  }

  private settle(from: StartedProcess): MaybeAsync<void> {
    this.setState('idle');
    // Recorded first: a crash during the steps after it leaves them undone, not run twice.
    from.provider.markSettled();
    return andThen(this.deps.observer.settle(), () => {
      // What settling sent the agent (the next todo, a goal's nudge) has it busy again.
      if (this.status !== 'idle') return;
      const reason = this.closeReasonAtSettle(from);
      if (reason !== undefined) void this.close(reason);
      else this.armIdleTimer();
    });
  }

  private closeReasonAtSettle(from: StartedProcess): CloseReason | undefined {
    if (this.pendingClose !== undefined) return this.pendingClose;
    if (
      from.credentialExpiresAt !== undefined &&
      from.credentialExpiresAt - this.deps.now() < TOKEN_EXPIRY_MARGIN_MS
    )
      return 'token';
    if (from.provider.outputBytes() > MAX_OUTPUT_BYTES) return 'log';
    if (!this.deps.keepWarm()) return 'machine';
    return undefined;
  }

  private onExit(exit: {
    code: number | null;
    signal: string | null;
    detail?: string;
  }): MaybeAsync<void> {
    const { ledger } = this.deps;
    const requested = this.closing !== undefined && this.closing !== 'failed';
    this.current = undefined;
    this.closing = undefined;
    this.pendingClose = undefined;
    this.clearIdleTimer();
    ledger.requeueHanded();
    this.setState('closed');
    for (const w of this.exitWaiters.splice(0)) w();
    if (requested) return;
    const started = ledger.in('started');
    this.carryOn(started);
    return andThen(this.endTurnOf(started), () => {
      this.futileExits++;
      const owed = ledger.in('accepted');
      const parked = this.parked;
      this.parked = false;
      if (owed.length === 0 || parked) return;
      if (this.futileExits >= MAX_FUTILE_RESTARTS) return this.deps.observer.gaveUp(owed, exit);
      // The retry policy's short wait for a failure nothing named, so a process that dies at once is not spun up in a tight loop.
      const wait =
        this.deps.restartDelayMs?.(this.futileExits) ?? backoffMs('broken', this.futileExits);
      this.restartTimer = setTimeout(() => {
        this.restartTimer = undefined;
        void this.deliverOwed();
      }, wait);
      this.restartTimer.unref();
    });
  }

  /**
   * The process that had begun `started` is gone. If the provider named a session it holds what it was given, so the
   * agent is asked to carry on and the original is never sent again; if it never named one it holds nothing, so the
   * message is sent. What was only `handed` goes to the next process either way.
   */
  private carryOn(started: LedgerEntry[], handed: LedgerEntry[] = []): void {
    const { ledger } = this.deps;
    const held =
      started.length > 0 && this.deps.wantedSpec(started[0]!).resumeSessionId !== undefined;
    ledger.requeueHanded(held ? handed : [...started, ...handed]);
    if (held) ledger.continueTaken(started);
  }

  /** The turn the dead process was in is over for the owner, quietly: what it had begun is owed again by `carryOn`. A turn the agent opened itself has no entry, and ends with its process all the same. */
  private endTurnOf(started: LedgerEntry[]): MaybeAsync<void> {
    return this.deps.observer.cutOff(started);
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
    const { idleCloseMs } = this.deps;
    this.idleTimer = setTimeout(
      () => void this.close('idle'),
      (typeof idleCloseMs === 'function' ? idleCloseMs() : idleCloseMs) ?? IDLE_CLOSE_MS,
    );
    this.idleTimer.unref();
  }

  private clearRestartTimer(): void {
    if (this.restartTimer !== undefined) clearTimeout(this.restartTimer);
    this.restartTimer = undefined;
  }

  private clearIdleTimer(): void {
    if (this.idleTimer !== undefined) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }
}
