// The computer's one screen session (spec/02 § Screen control — The session, The person comes
// first): which chat has the screen, who is driving it, and who is waiting. This is the only
// owner of that state. Everything else reads it through `viewOf` and hears of a change through
// `changed`; the gate, the tools and the surfaces keep none of it.

import type { ScreenBlocked, ScreenHolder, ScreenSessionView } from '@patch/wire';
import type { Logger } from 'pino';
import { abortable } from './abortable.js';
import type { InputGuard, PersonAction, ScreenDriver } from './driver.js';
import {
  ScreenBusyError,
  ScreenDisabledError,
  ScreenReleasedError,
  ScreenStillDrivingError,
  ScreenStoppedError,
  ScreenUserDrivingError,
} from './errors.js';
import { IDLE_FOR_MS } from './gate.js';

/** The agent has had control and no call has run for this long: the session ends. */
export const SESSION_IDLE_MS = 2 * 60_000;
/** Another chat's call waits this long for the session to end before failing `screen_busy`. */
export const QUEUE_WAIT_MS = 10 * 60_000;

export interface Clock {
  now(): number;
  /** Run `fn` after `ms`; the returned function cancels it. */
  after(ms: number, fn: () => void): () => void;
}

export const realClock: Clock = {
  now: () => Date.now(),
  after: (ms, fn) => {
    const t = setTimeout(fn, ms);
    t.unref();
    return () => clearTimeout(t);
  },
};

export interface SessionDeps {
  driver: Pick<ScreenDriver, 'showSession' | 'onPerson' | 'personLastSeenAt'>;
  logger: Logger;
  clock: Clock;
  /** The chat's name, for the banner and for `screen_busy`. */
  chatName: (chatId: string) => string;
  /** The session of `chatId` changed (began, ended, changed hands, a new action or wait). */
  changed: (chatId: string) => void;
  /** A person took over from `chatId`: its approval is spent. */
  tookOver: (chatId: string) => void;
  stopped: StoppedChats;
  /** Throws while a card waits that the call's input could answer in the person's place. */
  mayInput: (kind: CallKind) => void;
}

/** What a call is. */
export interface CallKind {
  label: string;
  /** It only reads: it may go first after a person hands back. */
  reads: boolean;
  /** A person allowed this one call and no other: a restricted turn's, or one on the Patch app. */
  once: boolean;
  /** What the person allowed is on the Patch app. */
  patch: boolean;
}

/** Chats a person stopped: their calls fail until a person next writes to them. Outlives a host restart. */
export type StoppedChats = Pick<Set<string>, 'has' | 'add' | 'delete'>;

/** One tool call's claim on the screen; its signal fires when Stop, the chat's rest or Disabled drops it. */
export interface ScreenCall {
  readonly chatId: string;
  readonly signal: AbortSignal;
  end(): void;
}

/**
 * What a call must have before it acts: the mode gate, then any system permission. `waiting` tells the
 * session which permission the call waits on (undefined once done).
 */
export type Admit = (waiting: (blocked: ScreenBlocked | undefined) => void) => Promise<void>;

/** A person's input is told apart from the agent's by the driver; the session only acts on what it reports. */
interface Arming {
  /** A person used the computer, or took over, before the driver was satisfied they were still. */
  interrupted: boolean;
  done: Promise<void>;
}

interface Holder {
  readonly chatId: string;
  readonly since: number;
  driver: ScreenHolder;
  action?: string;
  waitingFor?: ScreenBlocked;
  /** The banner is up on the computer. */
  shown: boolean;
  /** `showSession` for the agent is pending: it resolves once the person is still. */
  arming?: Arming;
  /** Calls inside the session, waiting or acting. */
  calls: number;
  /** Calls acting right now. */
  actions: number;
  /** Counts each take over, so an action can tell one happened while it ran. */
  takeovers: number;
  /** A person took over with nothing acting: the chat's next call is told so, once. */
  toTell: boolean;
  /** The agent has control again after a hand back: the next call may only read. */
  stale: boolean;
  lastFinished: number;
  cancelIdle?: () => void;
  /** Set while a hold that input began is due to end. */
  cancelRelease?: () => void;
}

const view = (h: Holder): ScreenSessionView => ({
  driver: h.driver,
  since: h.since,
  ...(h.action !== undefined ? { action: h.action } : {}),
  ...(h.waitingFor !== undefined ? { waitingFor: h.waitingFor } : {}),
});

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export class ScreenSession {
  private current: Holder | undefined;
  /** Calls from other chats, in the order they arrived. */
  private readonly queue: ScreenCall[] = [];
  private readonly calls = new Map<string, Set<AbortController>>();
  /** Everything waiting on a change of state, each re-checking its own condition. */
  private readonly checks = new Set<() => void>();

  constructor(private readonly deps: SessionDeps) {
    deps.driver.onPerson((action) => this.person(action));
  }

  /** The session as `chatId` has it; undefined when another chat has it or none is open. */
  viewOf(chatId: string): ScreenSessionView | undefined {
    return this.current?.chatId === chatId ? view(this.current) : undefined;
  }

  /** The open session, for Settings. */
  active(): { chatId: string; view: ScreenSessionView } | undefined {
    return this.current && { chatId: this.current.chatId, view: view(this.current) };
  }

  /** Nothing else is inside the session, so a helper restart cannot cut another call short. */
  soleCall(): boolean {
    return this.current?.calls === 1;
  }

  // ---- Who lets a chat in, and who ends it -------------------------------------------------

  /** A chat's tool call starts. Throws while the chat is stopped. */
  begin(chatId: string): ScreenCall {
    if (this.deps.stopped.has(chatId)) throw new ScreenStoppedError();
    const ctl = new AbortController();
    const set = this.calls.get(chatId) ?? new Set<AbortController>();
    this.calls.set(chatId, set);
    set.add(ctl);
    return {
      chatId,
      signal: ctl.signal,
      end: () => {
        set.delete(ctl);
        if (set.size === 0 && this.calls.get(chatId) === set) this.calls.delete(chatId);
      },
    };
  }

  /** Stop, from the banner, the chat or the phone: ends the session and blocks the chat. */
  stop(chatId: string): boolean {
    const h = this.current;
    if (h?.chatId !== chatId) return false;
    this.abortCalls(chatId, new ScreenStoppedError());
    this.end(h);
    this.deps.stopped.add(chatId);
    return true;
  }

  /** Stop in Settings: whichever chat has the session. */
  stopCurrent(): boolean {
    return this.current !== undefined && this.stop(this.current.chatId);
  }

  /** The host was set to Disabled: nothing is allowed to go on, queued calls included. */
  disable(): void {
    for (const chatId of [...this.calls.keys()]) this.abortCalls(chatId, new ScreenDisabledError());
    if (this.current) this.end(this.current);
  }

  /** The chat came to rest: its session ends and its waiting calls are dropped. */
  chatRested(chatId: string): void {
    this.abortCalls(chatId, new ScreenReleasedError());
    if (this.current?.chatId === chatId) this.end(this.current);
  }

  /** Ends the chat's session if it is only idle, so what a person does next here is no take over. */
  rest(chatId: string): void {
    const h = this.current;
    if (h?.chatId !== chatId || h.calls > 0 || h.driver !== 'agent') return;
    // It still has a take over to tell the agent of.
    if (h.toTell || h.stale) return;
    this.end(h);
  }

  /** A person sent this chat a message: the only thing that lifts a Stop. */
  personMessaged(chatId: string): void {
    if (this.deps.stopped.has(chatId)) this.deps.stopped.delete(chatId);
  }

  /** A surface's Take over / Hand back / Stop; ignored unless `chatId` has the session. */
  drive(chatId: string, action: 'take-over' | 'hand-back' | 'stop'): void {
    const h = this.current;
    if (h?.chatId !== chatId) return;
    if (action === 'stop') this.stop(chatId);
    else if (action === 'hand-back') this.handBack(h);
    else this.takeOver(h);
  }

  // ---- One call ---------------------------------------------------------------------------

  /**
   * Run one gated call inside the session: let it in (or queue it), wait for the person if they
   * have control, wait for any system permission, show the banner, then act.
   */
  async run<T>(
    call: ScreenCall,
    kind: CallKind,
    admit: Admit,
    work: (guard: InputGuard) => Promise<T>,
  ): Promise<T> {
    const h = await this.enter(call);
    try {
      await this.takeControl(call, h, kind.reads, admit);
      h.action = kind.label;
      h.actions += 1;
      this.deps.changed(h.chatId);
      const seq = h.takeovers;
      const live = (): void => {
        call.signal.throwIfAborted();
        if (h.takeovers !== seq) throw new ScreenUserDrivingError();
      };
      const mayInput = (): void => {
        live();
        this.deps.mayInput(kind);
      };
      const guard: InputGuard = {
        patch: kind.patch,
        step: async () => mayInput(),
        input: async (post) => {
          mayInput();
          return post();
        },
        release: (post) => post(),
      };
      let out: T;
      try {
        out = await work(guard);
      } catch (err) {
        live();
        throw err;
      } finally {
        h.actions -= 1;
      }
      live();
      return out;
    } finally {
      h.calls -= 1;
      h.lastFinished = this.deps.clock.now();
      // A call allowed once, or that failed before the agent had the screen, leaves nothing open behind it.
      const over = kind.once || !h.shown;
      if (h.calls === 0 && over && !h.arming && h.driver === 'agent') this.end(h);
      else this.scheduleIdle(h);
    }
  }

  /** The chat has the session open. */
  holds(chatId: string): boolean {
    return this.current?.chatId === chatId;
  }

  /** Joins the session (opening it when none is), or queues behind the chat that has it. */
  private async enter(call: ScreenCall): Promise<Holder> {
    const mine = (): boolean => this.current?.chatId === call.chatId;
    if (!mine()) {
      this.queue.push(call);
      try {
        await this.waitFor(call.signal, () => mine() || (!this.current && this.queue[0] === call), {
          ms: QUEUE_WAIT_MS,
          fail: () =>
            new ScreenBusyError(
              this.current ? this.deps.chatName(this.current.chatId) : 'Another chat',
            ),
        });
        call.signal.throwIfAborted();
      } catch (err) {
        this.leaveQueue(call);
        // It may have been this call's turn: let the next one see that it is now first.
        this.notify();
        throw err;
      }
      this.leaveQueue(call);
    }
    call.signal.throwIfAborted();
    const now = this.deps.clock.now();
    const opened = this.current === undefined;
    const h = (this.current ??= {
      chatId: call.chatId,
      since: now,
      driver: 'agent',
      shown: false,
      calls: 0,
      actions: 0,
      takeovers: 0,
      toTell: false,
      stale: false,
      lastFinished: now,
    });
    h.calls += 1;
    h.cancelIdle?.();
    if (opened) this.deps.changed(h.chatId);
    this.notify();
    return h;
  }

  private leaveQueue(call: ScreenCall): void {
    this.queue.splice(this.queue.indexOf(call), 1);
  }

  /** Waits until the agent has control and the banner says so, telling the agent what it missed. */
  private async takeControl(
    call: ScreenCall,
    h: Holder,
    reads: boolean,
    admit: Admit,
  ): Promise<void> {
    for (;;) {
      call.signal.throwIfAborted();
      if (h.toTell) {
        h.toTell = false;
        throw new ScreenUserDrivingError();
      }
      if (h.driver === 'user') {
        if (!h.arming) throw new ScreenStillDrivingError();
        await abortable(call.signal, h.arming.done);
        continue;
      }
      if (h.stale) {
        h.stale = false;
        if (!reads) throw new ScreenUserDrivingError();
      }
      await admit(this.waiting(h));
      if (this.userHas(h) || h.toTell) continue;
      if (h.shown && !h.arming) return;
      await abortable(call.signal, h.arming?.done ?? this.arm(h, false));
    }
  }

  /** Not a property read inline: it changes while a call awaits, which narrowing cannot see. */
  private userHas(h: Holder): boolean {
    return h.driver === 'user';
  }

  // ---- The banner and who is driving --------------------------------------------------------

  /**
   * Show the agent's banner. The driver resolves it once the person has been still for a second,
   * or reports their input first: only then does the agent have control.
   */
  private arm(h: Holder, handBack: boolean): Promise<void> {
    const arming: Arming = { interrupted: false, done: Promise.resolve() };
    h.arming = arming;
    arming.done = (async () => {
      try {
        await this.deps.driver.showSession({
          driver: 'agent',
          title: this.deps.chatName(h.chatId),
        });
      } catch (err) {
        if (h.arming === arming) h.arming = undefined;
        throw err;
      }
      if (this.current !== h || h.arming !== arming) return;
      h.arming = undefined;
      h.shown = true;
      if (arming.interrupted) {
        this.draw(h, 'user');
      } else {
        h.driver = 'agent';
        h.cancelRelease?.();
        h.stale = handBack;
        // The idle time is the agent's own: however long the person drove does not count.
        h.lastFinished = this.deps.clock.now();
        this.deps.changed(h.chatId);
        this.scheduleIdle(h);
      }
      this.notify();
    })();
    return arming.done;
  }

  private handBack(h: Holder): void {
    if (h.driver !== 'user' || h.arming) return;
    this.arm(h, true).catch((err: unknown) => this.keepHold(h, err));
  }

  private keepHold(h: Holder, err: unknown): void {
    this.deps.logger.error(
      { err: message(err), chatId: h.chatId },
      'could not hand the screen back: the person keeps control',
    );
    this.scheduleRelease(h, this.deps.clock.now());
  }

  /** A hold that input began ends once nobody has used the computer for 2 minutes. */
  private scheduleRelease(h: Holder, lastInput: number): void {
    h.cancelRelease?.();
    if (this.current !== h || h.driver !== 'user') return;
    const left = lastInput + IDLE_FOR_MS - this.deps.clock.now();
    h.cancelRelease = this.deps.clock.after(left, () => {
      this.releaseIfStill(h, lastInput).catch((err: unknown) => this.keepHold(h, err));
    });
  }

  private async releaseIfStill(h: Holder, lastInput: number): Promise<void> {
    const seen = Math.max(lastInput, (await this.deps.driver.personLastSeenAt()) ?? lastInput);
    if (this.current !== h) return;
    if (this.deps.clock.now() - seen < IDLE_FOR_MS) this.scheduleRelease(h, seen);
    else this.handBack(h);
  }

  private takeOver(h: Holder): void {
    if (h.arming) h.arming.interrupted = true;
    if (h.driver === 'user') return;
    h.driver = 'user';
    h.takeovers += 1;
    h.toTell = h.actions === 0;
    h.cancelIdle?.();
    this.deps.tookOver(h.chatId);
    if (!h.waitingFor && !h.arming) this.draw(h, 'user');
    this.deps.changed(h.chatId);
    this.notify();
  }

  /** Something a person did at the computer, reported by the driver. */
  private person(action: PersonAction): void {
    const h = this.current;
    if (!h) return;
    if (action === 'stop') this.stop(h.chatId);
    else if (action === 'hand-back') this.handBack(h);
    // While a call waits on a system permission, giving it takes the mouse: not a take over.
    else if (!h.waitingFor) {
      this.takeOver(h);
      this.scheduleRelease(h, this.deps.clock.now());
    }
  }

  /** What a call is waiting for the person at the computer to allow; the banner is down meanwhile. */
  private waiting(h: Holder): (blocked: ScreenBlocked | undefined) => void {
    return (blocked) => {
      if (this.current !== h || blocked?.permission === h.waitingFor?.permission) return;
      if (blocked) {
        h.waitingFor = blocked;
        if (h.shown || h.arming) {
          h.arming = undefined;
          this.clearBanner(h);
        }
      } else {
        delete h.waitingFor;
        if (!h.shown && !h.arming && h.driver === 'user') this.draw(h, 'user');
      }
      this.deps.changed(h.chatId);
    };
  }

  private draw(h: Holder, driver: ScreenHolder): void {
    h.shown = true;
    this.deps.driver
      .showSession({ driver, title: this.deps.chatName(h.chatId) })
      .catch((err: unknown) =>
        this.deps.logger.error(
          { err: message(err), chatId: h.chatId },
          'could not show the screen session on the computer',
        ),
      );
  }

  private clearBanner(h: Holder): void {
    h.shown = false;
    this.deps.driver
      .showSession(null)
      .catch((err: unknown) =>
        this.deps.logger.error({ err: message(err) }, 'could not clear the screen session'),
      );
  }

  // ---- Ending ------------------------------------------------------------------------------

  private end(h: Holder): void {
    if (this.current !== h) return;
    h.cancelIdle?.();
    h.cancelRelease?.();
    this.current = undefined;
    if (h.shown || h.arming) {
      h.arming = undefined;
      this.clearBanner(h);
    }
    this.deps.changed(h.chatId);
    this.notify();
  }

  /** The session ends once the agent has had control and no call has run for 2 minutes. */
  private scheduleIdle(h: Holder): void {
    h.cancelIdle?.();
    delete h.cancelIdle;
    if (this.current !== h || h.calls > 0 || h.driver !== 'agent' || h.arming || h.waitingFor)
      return;
    const left = h.lastFinished + SESSION_IDLE_MS - this.deps.clock.now();
    h.cancelIdle = this.deps.clock.after(Math.max(0, left), () => this.end(h));
  }

  private abortCalls(chatId: string, reason: Error): void {
    for (const ctl of this.calls.get(chatId) ?? []) ctl.abort(reason);
  }

  // ---- Waiting -----------------------------------------------------------------------------

  private notify(): void {
    for (const check of [...this.checks]) check();
  }

  /** Resolves once `ready()` holds (checked after every change); rejects on abort or when `limit` passes. */
  private waitFor(
    signal: AbortSignal,
    ready: () => boolean,
    limit: { ms: number; fail: () => Error },
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const settle = (finish: () => void): void => {
        this.checks.delete(check);
        cancel();
        signal.removeEventListener('abort', onAbort);
        finish();
      };
      const check = (): void => {
        if (ready()) settle(resolve);
      };
      const onAbort = (): void => settle(() => reject(signal.reason));
      const cancel = this.deps.clock.after(limit.ms, () => settle(() => reject(limit.fail())));
      this.checks.add(check);
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
      else check();
    });
  }
}
