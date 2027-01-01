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
import { isRestrictedEntry, messageUuid } from './ledger.js';
import { specHash, type SessionSpec } from './spec.js';
import { andThen, type MaybeAsync } from './maybeAsync.js';
import { TurnFailedError } from '../providers/claude/limits.js';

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
/** A stop the agent has not answered by now ends its process instead: Stop always ends the turn. */
export const STOP_GRACE_MS = 15_000;

/** What a turn fails with when the agent says it is done with a message it never began. */
export const NEVER_RUN = 'The agent skipped this message without running it';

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
  started(entry: LedgerEntry): MaybeAsync<void>;
  /** What the agent said. */
  output(output: unknown): MaybeAsync<void>;
  /** Everything handed over has been worked through; the one place the chat is settled. */
  settle(): MaybeAsync<void>;
  /** The process went on its own. The turn it was in ends quietly; what it had begun is owed again. True when a new process carries it on, false when the owner has given it up. */
  died(
    entries: LedgerEntry[],
    exit: { code: number | null; signal: string | null; detail?: string },
  ): MaybeAsync<boolean>;
  /** The runner a previous host left could not be reached; said once, loudly, before its work is carried on without it. */
  survivorLost?(error: Error): void;
  /** The provider reported a failure; the process is closed and the owner judges it. True when the turn goes round again: what was started is owed once more. */
  failed(failure: SessionFailure): MaybeAsync<boolean>;
  /** The ledger now says what became of the failed turn: the owner lets go of the branch when nothing more is owed. */
  failureSettled(): void;
  requiresAction(): void;
  /** The messages that asked for a process are withdrawn: it could not be started, or the owner refused the turn. The owner says why, or true when the turn goes round again and is owed as it was. */
  startFailed(entries: LedgerEntry[], error: Error): MaybeAsync<boolean>;
}

export interface ChatSessionDeps {
  chatId: string;
  ledger: Ledger;
  /** Whether a process may start now, and on which account (Q1 and Q2). Undefined: the turn waits or has ended, and the owner will ask for a delivery again. */
  admit(): Promise<{ accountId: string | undefined } | undefined>;
  /** Start the process. Called only with no process running; `abort` is fired by a stop that comes before it is up. */
  start(abort: AbortController, go: { accountId: string | undefined }): Promise<StartedProcess>;
  /** The live-changeable settings the chat wants now. */
  wantedLive(entry: LedgerEntry): LiveSettings;
  /** What a process must have been started with to be given this message. */
  wantedSpec(entry: LedgerEntry): SessionSpec;
  /** Whether the chat's log already holds this localId. */
  inLog(localId: string): boolean;
  observer: SessionObserver;
  now(): number;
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
  private deliverAfterExit = false;
  private closing: CloseReason | undefined;
  private pendingClose: CloseReason | undefined;
  private launching: Promise<void> | undefined;
  /** The provider's failure is the owner's to judge; the exit that follows it is not the process dying on its own. */
  private failureHandled = false;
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

  /** The messages the agent has not been heard to begin; only those ahead of `before` when it is named. */
  waitingUuids(before?: string): Set<string> {
    const waiting = this.deps.ledger.in('accepted', 'handed');
    const at = waiting.findIndex((e) => e.localId === before);
    return new Set(
      (before === undefined ? waiting : waiting.slice(0, Math.max(at, 0))).map((e) => e.uuid),
    );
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
  async edit(
    localId: string,
    content: string,
    asked?: TurnMeta['asked'],
    restricted?: boolean,
  ): Promise<boolean> {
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
    if (edited) ledger.rewrite(target.uuid, content, asked, restricted);
    await this.deliverOwed();
    return edited;
  }

  /** End the turn running now; what was handed behind it runs next. */
  async interrupt(): Promise<void> {
    await this.current?.provider.interrupt();
  }

  /** Stop everything: messages not yet started are withdrawn, and the running turn is interrupted. Returns the ones withdrawn. */
  async stop(): Promise<LedgerEntry[]> {
    this.launchAbort?.abort();
    const waiting = this.deps.ledger.in('accepted', 'handed');
    const withdrawn: LedgerEntry[] = [];
    for (const entry of waiting) if (await this.cancel(entry.localId)) withdrawn.push(entry);
    await this.stopCurrent();
    // What a process ended before it was heard to begin is owed again, but not after a stop.
    for (const entry of waiting) if (await this.cancel(entry.localId)) withdrawn.push(entry);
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
    if (this.launching !== undefined) await this.launching;
    if (this.current === undefined) return;
    this.closing = reason;
    const gone = this.untilExited();
    this.current.provider.close();
    await gone;
  }

  /** The process's credential has run out, or will within what a settled turn is given: a turn that carried on would meet a 401. */
  credentialLapsed(): boolean {
    const until = this.current?.credentialExpiresAt;
    return until !== undefined && until - this.deps.now() < TOKEN_EXPIRY_MARGIN_MS;
  }

  /** The provider named the session the process is on: a later message resumes that one, not another. */
  continuesSession(sessionId: string): void {
    if (this.current !== undefined)
      this.current.spec = { ...this.current.spec, resumeSessionId: sessionId };
  }

  /** The newest turn that failed is owed again, as it was. False when there is none. Call `deliverOwed` to run it. */
  revive(): boolean {
    return this.deps.ledger.revive() !== undefined;
  }

  /** The agent said something other than a refusal: its session holds what it has begun. */
  tookOutput(): void {
    this.deps.ledger.markTook();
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
    if (this.status === 'busy' || this.status === 'starting' || this.launchInFlight)
      this.pendingClose = reason;
    else await this.close(reason);
  }

  /**
   * Pick up after a host restart. With the previous host's process still running it is taken over, and
   * anything written down that never reached it is handed over now. Without one, what it had begun is owed
   * again as it stands, and the owner asks whether it can go (Q1) and what to send (Q2).
   */
  async resume(survivor: StartedProcess | undefined): Promise<void> {
    if (survivor !== undefined) {
      const { ledger } = this.deps;
      this.attach(survivor);
      ledger.requeueHanded(ledger.in('handed').filter((e) => !survivor.provider.given.has(e.uuid)));
      this.setState(ledger.in('handed', 'started').length > 0 ? 'busy' : 'idle');
      if (this.owes()) void this.deliverOwed();
      // An idle process taken over for a chat no person is in is closed now, as at settle.
      else if (!this.deps.keepWarm()) void this.close('machine');
      else this.armIdleTimer();
      return;
    }
    this.requeueUnfinished();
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

  /** A process is being asked for or started: the session is working though it has no process yet. */
  get launchInFlight(): boolean {
    return this.launching !== undefined;
  }

  /** Give the agent every message written down for it that it does not yet have. */
  async deliverOwed(): Promise<void> {
    for (;;) {
      if (this.closing !== undefined) await this.untilExited();
      while (this.launching !== undefined) await this.launching;
      if (this.current === undefined) break;
      if (!this.staleFor(this.current)) {
        if (!this.inOwnRestrictedTurn()) this.flush();
        return;
      }
      // Started with something the next message needs different: it waits for a settle and a new process.
      await this.closeWhenIdle('settings');
      // A person's "now" cuts the turn short rather than wait for it.
      if (this.status === 'busy' && this.deps.ledger.in('accepted')[0]?.mode === 'now')
        await this.interrupt();
      if (this.current !== undefined) await this.untilExited();
    }
    if (this.deps.ledger.in('accepted').length === 0) return;
    this.launching = this.admitAndLaunch().finally(() => {
      this.launching = undefined;
    });
    await this.launching;
  }

  /**
   * The agent opened the running turn by itself after a restricted one, which it inherits: like any
   * restricted turn it is not joined, and what is owed goes in when it is idle.
   */
  private inOwnRestrictedTurn(): boolean {
    const { ledger } = this.deps;
    return (
      this.status === 'busy' &&
      ledger.in('handed', 'started').length === 0 &&
      ledger.in('accepted')[0]?.mode !== 'now' &&
      ledger.latestTurnRestricted
    );
  }

  /** The next message owed needs a process started differently from this one. */
  private staleFor(proc: StartedProcess): boolean {
    const [next] = this.deps.ledger.in('accepted');
    return next !== undefined && this.needsOther(next, proc);
  }

  private needsOther(entry: LedgerEntry, proc: StartedProcess): boolean {
    return specHash(this.deps.wantedSpec(entry)) !== specHash(proc.spec);
  }

  private async admitAndLaunch(): Promise<void> {
    const go = await this.deps.admit();
    if (go !== undefined && this.deps.ledger.in('accepted').length > 0) await this.launch(go);
  }

  /** The turn cannot go: what asked for a process is withdrawn, and the owner says why. */
  /** The turn's message is drawn in the record at `seq`: a later go does not draw it again. */
  noteDrawn(uuid: string, seq: number): void {
    this.deps.ledger.noteDrawn(uuid, seq);
  }

  async refuse(error: Error): Promise<void> {
    const asked = this.deps.ledger.in('accepted');
    const again = await this.deps.observer.startFailed(asked, error);
    // Until the owner has answered they are still owed, so a Stop or a withdrawal meanwhile is the person's and stands.
    if (!again) for (const e of asked) this.deps.ledger.advance(e.uuid, 'cancelled');
    this.deps.observer.failureSettled();
    if (again) void this.deliverOwed();
  }

  private async launch(go: { accountId: string | undefined }): Promise<void> {
    this.setState('starting');
    let started: StartedProcess;
    const abort = (this.launchAbort = new AbortController());
    try {
      started = await this.deps.start(abort, go);
    } catch (err) {
      this.setState('closed');
      await this.refuse(err instanceof Error ? err : new Error(String(err)));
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
    let handed = 0;
    for (const entry of owed) {
      if (!(launched && handed === 0) && this.needsOther(entry, proc)) break;
      if (this.mustHold(entry, proc)) break;
      this.applyLive(proc, entry);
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
    const working = this.deps.ledger.in('handed', 'started');
    if (working.length === 0) return false;
    // A restricted turn is neither joined nor joins; a person's "now" still cuts one short.
    if (isRestrictedEntry(entry)) return true;
    if (entry.mode === 'now') return false;
    if (working.some(isRestrictedEntry)) return true;
    const { takes } = proc.provider;
    return !takes.steer || (entry.mode === 'afterTurn' && !takes.afterTurn);
  }

  /** A model or permission mode changed since the process last heard of it: it is told before the next message. */
  private applyLive(proc: StartedProcess, entry: LedgerEntry): void {
    const want = this.deps.wantedLive(entry);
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
    // A process whose failure the owner has judged is finished: what it reports after (the message cancelled, idle,
    // the error again) would undo that judgement. Only its exit is heard.
    if (this.failureHandled && event.type !== 'exited') return;
    const { ledger, observer } = this.deps;
    switch (event.type) {
      case 'busy':
        this.setState('busy');
        break;
      case 'started': {
        const entry = ledger.advance(event.uuid, 'started');
        if (entry !== undefined) return observer.started(entry);
        break;
      }
      case 'completed': {
        const skipped = ledger.in('handed').find((e) => e.uuid === event.uuid);
        if (skipped !== undefined) {
          ledger.advance(event.uuid, 'started');
          observer.started(skipped);
          const error = new TurnFailedError(NEVER_RUN, undefined, false, true);
          return this.handle(from, { type: 'failed', failure: { error } });
        }
        ledger.advance(event.uuid, 'completed');
        break;
      }
      case 'cancelled':
        ledger.advance(event.uuid, 'cancelled');
        break;
      case 'output':
        return observer.output(event.output);
      case 'requiresAction':
        observer.requiresAction();
        break;
      case 'failed': {
        if (isProcessLost(event.failure.error)) {
          // Only the process went: its exit, which follows, carries what it had begun on to a new one.
          this.closing ??= 'failed';
          from.provider.close();
          break;
        }
        // What it had started is what failed; the owner judges it once. A turn that goes round again is owed as it was.
        this.closing ??= 'failed';
        this.failureHandled = true;
        // A process that failed before it began what it was handed failed that, not nothing: handed on to the next
        // process unjudged, a failure that comes before any start would start one process after another.
        const [first] = ledger.in('started').length === 0 ? ledger.in('handed') : [];
        const begun = first && ledger.advance(first.uuid, 'started');
        const judged = andThen(begun && observer.started(begun), () =>
          observer.failed(event.failure),
        );
        return andThen(judged, (again) => {
          // What had started is what failed, whatever the provider reported: the ledger is the record of it.
          const started = ledger.in('started');
          if (again) ledger.retry(started);
          else for (const e of started) ledger.advance(e.uuid, 'cancelled');
          from.provider.close();
          observer.failureSettled();
          // Whatever was only handed over, or waits behind, goes to the next process either way.
          this.deliverAfterExit = true;
          if (again) void this.deliverOwed();
        });
      }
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
    const stopped = this.closing === 'stop' || this.closing === 'token';
    const requested =
      (this.closing !== undefined && this.closing !== 'failed') || this.failureHandled;
    this.current = undefined;
    this.closing = undefined;
    this.failureHandled = false;
    this.pendingClose = undefined;
    this.clearIdleTimer();
    this.setState('closed');
    for (const w of this.exitWaiters.splice(0)) w();
    if (requested) {
      // Its turn ended with it, and a process that was ended does not report that itself.
      if (stopped) for (const e of ledger.in('started')) ledger.advance(e.uuid, 'cancelled');
      ledger.requeueHanded();
      if (this.deliverAfterExit && ledger.in('accepted').length > 0) void this.deliverOwed();
      this.deliverAfterExit = false;
      return;
    }
    const started = this.requeueUnfinished();
    return andThen(this.deps.observer.died(started, exit), (carriedOn) => {
      if (carriedOn && ledger.in('accepted').length > 0) void this.deliverOwed();
    });
  }

  /**
   * What the dead process had been handed is owed again, ahead of what waited. What it had begun is marked as taken:
   * its session holds it (`sessionHolds`). Returns what it had begun.
   */
  private requeueUnfinished(): LedgerEntry[] {
    const { ledger } = this.deps;
    ledger.markTook();
    const unfinished = ledger.in('handed', 'started');
    const began = unfinished.filter((e) => e.state === 'started');
    ledger.retry(unfinished);
    return began;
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

  private clearIdleTimer(): void {
    if (this.idleTimer !== undefined) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }
}
