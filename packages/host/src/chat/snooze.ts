import {
  MAX_SNOOZE_RECORDS,
  SNOOZE_UNTIL_COMPLETE,
  backSetToClear,
  deriveSnoozeOutcome,
  openSnoozeRecord,
  type ChatActivity,
  type SnoozeRecord,
} from '@patch/wire';
import type { ChatState } from '../chatState.js';
import { renderGoalTranscript } from '../goalEval.js';
import type { ChatPart } from './context.js';
import { assertOrdinaryThread } from './errors.js';
import { isAskingQuestion } from './hostFacts.js';
import { KeyedTimers } from './keyedTimers.js';

/** How often the wall-clock sweep checks for lapsed snoozes. */
const SWEEP_MS = 30_000;
const STRANDED_GRACE_MS = 2 * 60_000;
/** The longest a snooze held by a goal lasts, so a watch that never fires cannot hold a chat for ever. */
const UNTIL_DONE_LIMIT_MS = 24 * 60 * 60_000;
/** How often a limit that was held off (waiting on an outside party) looks again. */
const LIMIT_RECHECK_MS = 60 * 60_000;

export type SnoozeHost = ChatPart<
  'chatLog' | 'pending' | 'recovery' | 'stateEvent' | 'goals',
  'snoozeStrandedGraceMs' | 'snoozeUntilDoneLimitMs' | 'draftGoal'
>;

export interface SnoozeRestore {
  until: number;
  setId: string;
  waitForSet: boolean;
}

/**
 * Snooze (spec/04 § Snooze): `snoozedUntil` is an absolute epoch ms, or SNOOZE_UNTIL_COMPLETE,
 * which ends when the chat's work does. Orthogonal to status: the chat keeps running, only where it
 * is listed changes. Each snooze is a record, closed with the outcome the Back state reports.
 */
export class ChatSnooze {
  private readonly timers = new KeyedTimers();
  private readonly limitTimers = new KeyedTimers();
  private readonly strandedTimers = new KeyedTimers();
  /** Wall-clock backstop: setTimeout counts monotonic time, which pauses while the host sleeps. */
  private readonly sweep = new KeyedTimers<'sweep'>();
  private readonly lastActivity = new Map<string, ChatActivity>();
  /** Snoozed chats that were already waiting on a person when the snooze began. */
  private readonly waitingAtStart = new Set<string>();

  constructor(private readonly host: SnoozeHost) {}

  dispose(): void {
    this.timers.dispose();
    this.limitTimers.dispose();
    this.strandedTimers.dispose();
    this.sweep.dispose();
  }

  /** `null` unsnoozes. A time in the past throws rather than being rounded up. */
  async set(
    chatId: string,
    until: number | null,
    opts: { setId?: string; byAgent?: boolean; waitForSet?: boolean } = {},
  ): Promise<void> {
    const state = this.host.chatState.require(chatId);
    assertOrdinaryThread(chatId, 'setSnoozed', 'snoozed');
    const now = this.host.now();
    if (until !== null && until <= now) {
      throw new Error(`setSnoozed: snoozedUntil ${until} is in the past (now ${now})`);
    }
    if (opts.waitForSet === true && (until !== SNOOZE_UNTIL_COMPLETE || !opts.setId)) {
      throw new Error('setSnoozed: waitForSet needs an until-complete snooze with a setId');
    }
    if (until === SNOOZE_UNTIL_COMPLETE) {
      const joinsBusySet =
        opts.waitForSet === true && this.setMembers(opts.setId!).some((id) => id !== chatId);
      // A chat with no goal is drafted one, and the goal is what it waits for. A running turn or
      // running agents are already something to wait for, so a chat with either is snoozed on
      // them as it is. A watch or a self-wake is not: those still get a goal.
      if (
        state.goal === null &&
        opts.waitForSet !== true &&
        state.snoozedUntil !== until &&
        !this.host.pending.hasRunningTurnOrDelegates(chatId)
      ) {
        await this.draftGoal(chatId, state);
      }
      if (!this.host.pending.hasWorkToComplete(chatId) && !joinsBusySet) {
        throw new Error(`setSnoozed: ${chatId} has nothing to wait for, so it was not snoozed`);
      }
    }
    if (state.snoozedUntil === until) {
      this.host.emitState(chatId);
      return;
    }
    const open = openSnoozeRecord(state.snoozeRecords);
    if (until !== null) {
      if (open) {
        this.replaceLast(chatId, state, { ...open, until });
      } else {
        this.clearBack(chatId);
        this.openRecord(chatId, state, until, now, opts);
      }
    } else if (open) {
      // A person unsnoozing is interacting; an agent's patch_send_to is the chat coming back.
      this.closeRecord(chatId, state, now, opts.byAgent !== true);
    }
    this.apply(chatId, state, until);
    this.host.emitState(chatId);
  }

  private openRecord(
    chatId: string,
    state: ChatState,
    until: number,
    now: number,
    opts: { setId?: string; waitForSet?: boolean },
  ): void {
    const record: SnoozeRecord = {
      setId: opts.setId ?? `set-${chatId}-${now}`,
      startedAt: now,
      startSeq: this.host.chatLog.recordedHighWater(chatId),
      until,
      endedAt: null,
      outcome: { kind: 'none' },
      ...(opts.waitForSet === true ? { waitForSet: true } : {}),
      backCleared: false,
    };
    state.snoozeRecords = [...state.snoozeRecords, record].slice(-MAX_SNOOZE_RECORDS);
    const activity = this.host.stateEvent.aggregateActivity(chatId);
    this.lastActivity.set(chatId, activity);
    if (activity === 'awaiting-permission' || isAskingQuestion(state)) {
      this.waitingAtStart.add(chatId);
    }
  }

  /** The one writer of the snooze fields: state, section-move bump, meta and timers. */
  private apply(chatId: string, state: ChatState, until: number | null): void {
    state.snoozedUntil = until;
    this.bumpForSectionMove(state);
    this.persist(chatId, state);
    this.arm(chatId, until);
  }

  private persist(chatId: string, state: ChatState): void {
    this.host.metaStore.update(chatId, (m) => ({
      ...m,
      snoozedUntil: state.snoozedUntil,
      snoozeRecords: state.snoozeRecords,
      updatedAt: m.updatedAt,
    }));
  }

  /**
   * Hide and snooze change what a surface shows, so `lastUpdated` must move without counting as
   * activity. Strictly increasing, so two changes in one millisecond still order.
   */
  bumpForSectionMove(state: { lastUpdated: number }): void {
    state.lastUpdated = Math.max(this.host.now(), state.lastUpdated + 1);
  }

  /** A timed snooze that outlasts a restart: re-arm it, or let it lapse if its time went by. */
  rearm(chatId: string): void {
    const state = this.host.chatState.get(chatId);
    if (!state || state.snoozedUntil === null) return;
    if (state.snoozedUntil === SNOOZE_UNTIL_COMPLETE) this.armLimit(chatId);
    else if (state.snoozedUntil <= this.host.now()) this.lapse(chatId);
    else this.arm(chatId, state.snoozedUntil);
  }

  /** The first interaction with any chat of a set that came back clears the whole set's Back state. */
  clearBack(chatId: string): void {
    const ids = backSetToClear(
      this.host.chatState.list().map((c) => ({ chatId: c.chatId, snoozeRecords: c.snoozeRecords })),
      chatId,
    );
    for (const id of ids) {
      const state = this.host.chatState.get(id);
      const last = state?.snoozeRecords[state.snoozeRecords.length - 1];
      if (!state || !last) continue;
      this.replaceLast(id, state, { ...last, backCleared: true });
      this.host.emitState(id);
    }
  }

  /** Called on every state emit: cheap when nothing is snoozed. */
  observe(chatId: string): void {
    this.trackOutcome(chatId);
    this.wakeIfComplete(chatId);
  }

  /** A turn finishing, an error or waiting on a person is noted so the Back state can say so. */
  private trackOutcome(chatId: string): void {
    const state = this.host.chatState.get(chatId);
    const open = state ? openSnoozeRecord(state.snoozeRecords) : null;
    if (!state || !open) {
      this.lastActivity.delete(chatId);
      return;
    }
    const now = this.host.now();
    const prev = this.lastActivity.get(chatId);
    const activity = this.host.stateEvent.aggregateActivity(chatId);
    this.lastActivity.set(chatId, activity);
    const next: SnoozeRecord = { ...open };
    if (prev === 'running' && activity === 'idle') next.finishedAt = now;
    if (activity === 'errored' && prev !== 'errored') next.erroredAt = now;
    if (activity === 'errored' && state.lastError) {
      next.error = { code: state.lastError.code, message: state.lastError.message };
    }
    const waiting = activity === 'awaiting-permission' || isAskingQuestion(state);
    if (waiting && next.waitingSince === undefined) next.waitingSince = now;
    if (!waiting && next.waitingSince !== undefined) delete next.waitingSince;
    if (
      next.finishedAt !== open.finishedAt ||
      next.erroredAt !== open.erroredAt ||
      next.error?.message !== open.error?.message ||
      next.waitingSince !== open.waitingSince
    ) {
      this.replaceLast(chatId, state, next);
    }
  }

  /**
   * "Until complete" ends when the chat's work does (no turn, no goal left to judge, no delegate),
   * or sooner when it stops for a person (a permission, a question, an error the retry ladder has
   * given up on), since nothing more happens without them.
   */
  wakeIfComplete(chatId: string): void {
    const state = this.host.chatState.get(chatId);
    if (!state || state.snoozedUntil !== SNOOZE_UNTIL_COMPLETE) return;
    const activity = this.host.stateEvent.aggregateActivity(chatId);
    const waiting = activity === 'awaiting-permission' || isAskingQuestion(state);
    // Only a stop that begins after the snooze counts.
    if (!waiting) this.waitingAtStart.delete(chatId);
    const needsPerson =
      (waiting && !this.waitingAtStart.has(chatId)) ||
      (activity === 'errored' && !this.host.recovery.retrying(chatId));
    if (needsPerson) {
      this.wake(
        chatId,
        activity === 'errored'
          ? 'it hit an error'
          : activity === 'awaiting-permission'
            ? 'it is waiting for your permission'
            : 'it needs you',
      );
      return;
    }
    const open = openSnoozeRecord(state.snoozeRecords);
    if (open?.waitForSet === true) {
      const members = this.setMembers(open.setId);
      if (members.some((id) => this.host.pending.hasWorkToComplete(id))) return;
      for (const id of members) this.wake(id);
      return;
    }
    this.watchForStranded(chatId);
    if (this.host.pending.hasWorkToComplete(chatId)) return;
    this.wake(chatId);
  }

  /** A question or report ends an until-complete snooze now, whatever work is left. */
  wakeIfUntilComplete(chatId: string): void {
    if (this.host.chatState.get(chatId)?.snoozedUntil === SNOOZE_UNTIL_COMPLETE) this.wake(chatId);
  }

  /** Arm (or cancel) the grace timer that ends a stranded goal-held snooze. */
  watchForStranded(chatId: string): void {
    if (this.host.chatState.get(chatId)?.snoozedUntil !== SNOOZE_UNTIL_COMPLETE) return;
    if (!this.host.pending.isStranded(chatId)) {
      this.strandedTimers.clear(chatId);
      return;
    }
    if (this.strandedTimers.has(chatId)) return;
    this.strandedTimers.set(
      chatId,
      this.host.opts.snoozeStrandedGraceMs ?? STRANDED_GRACE_MS,
      () => {
        const cur = this.host.chatState.get(chatId);
        if (cur?.snoozedUntil !== SNOOZE_UNTIL_COMPLETE || !this.host.pending.isStranded(chatId)) {
          return;
        }
        this.host.logger.warn({ chatId }, 'snooze until done: nothing left to wake the chat');
        this.wake(chatId, 'nothing is left running and the goal is not met');
      },
    );
  }

  private armLimit(chatId: string, recheckInMs?: number): void {
    this.clearLimit(chatId);
    const state = this.host.chatState.get(chatId);
    const open = state ? openSnoozeRecord(state.snoozeRecords) : null;
    if (!open) return;
    const limit = this.host.opts.snoozeUntilDoneLimitMs ?? UNTIL_DONE_LIMIT_MS;
    const delay = recheckInMs ?? Math.max(0, open.startedAt + limit - this.host.now());
    this.limitTimers.set(chatId, delay, () => {
      const cur = this.host.chatState.get(chatId);
      if (cur?.snoozedUntil !== SNOOZE_UNTIL_COMPLETE) return;
      if (recheckInMs === undefined && this.host.now() < open.startedAt + limit) {
        return this.armLimit(chatId);
      }
      // Waiting on an outside party is not the agent running out of time.
      if (cur.goalProgress?.waitingOnOthers === true || this.host.pending.awaitingOutside(chatId)) {
        this.armLimit(chatId, LIMIT_RECHECK_MS);
        return;
      }
      this.host.logger.warn({ chatId }, 'snooze until done: time limit reached');
      this.wake(chatId, 'it ran out of time before the goal was met');
    });
  }

  private clearLimit(chatId: string): void {
    this.limitTimers.clear(chatId);
    this.strandedTimers.clear(chatId);
  }

  /** The goal "Snooze until complete" offers a chat that has none, written from its conversation. Sets nothing. */
  async draftGoalText(chatId: string): Promise<string> {
    const state = this.host.chatState.require(chatId);
    const goal = await this.writeGoal(chatId, state);
    if (goal === undefined) throw new Error('this chat has no conversation to draft a goal from');
    if (goal === null) throw new Error('could not draft a goal from this chat');
    return goal;
  }

  /** `undefined`: no drafter or nothing to draft from. `null`: the draft failed. */
  private async writeGoal(chatId: string, state: ChatState): Promise<string | null | undefined> {
    // Optional so host tests never touch the SDK; the real host always sets it.
    const { draftGoal } = this.host.opts;
    if (!draftGoal) return undefined;
    // After a compaction the window can hold only the summary. With nothing to draft from, the
    // snooze still holds until the chat's work ends; a goal is only an extra check on that.
    if (!state.lastMessages.some((m) => m.content.trim() !== '')) return undefined;
    return draftGoal({
      chatId,
      transcript: renderGoalTranscript(state.lastMessages),
      folder: state.folder,
      ...(state.model ? { chatModel: state.model } : {}),
    });
  }

  private async draftGoal(chatId: string, state: ChatState): Promise<void> {
    const goal = await this.writeGoal(chatId, state);
    if (goal === undefined) return;
    if (goal === null) {
      throw new Error('setSnoozed: could not draft a goal from this chat, so it was not snoozed');
    }
    await this.host.goals.setGoal(chatId, goal);
  }

  /** Chats snoozed until complete as part of one project snooze (same set id). */
  private setMembers(setId: string): string[] {
    return this.host.chatState
      .list()
      .filter((c) => {
        if (c.snoozedUntil !== SNOOZE_UNTIL_COMPLETE) return false;
        const open = openSnoozeRecord(c.snoozeRecords);
        return open?.waitForSet === true && open.setId === setId;
      })
      .map((c) => c.chatId);
  }

  private replaceLast(chatId: string, state: ChatState, next: SnoozeRecord): void {
    if (state.snoozeRecords.length === 0) return;
    state.snoozeRecords = [...state.snoozeRecords.slice(0, -1), next];
    this.persist(chatId, state);
  }

  /** Close the open record, fixing the outcome from where the chat is now. */
  private closeRecord(chatId: string, state: ChatState, endedAt: number, cleared: boolean): void {
    const open = openSnoozeRecord(state.snoozeRecords);
    if (!open) return;
    this.lastActivity.delete(chatId);
    this.waitingAtStart.delete(chatId);
    this.replaceLast(chatId, state, {
      ...open,
      endedAt,
      backCleared: cleared,
      outcome: deriveSnoozeOutcome({
        activity: this.host.stateEvent.aggregateActivity(chatId),
        askingQuestion: isAskingQuestion(state),
        finishedAt: open.finishedAt,
        erroredAt: open.erroredAt,
        error: open.error,
        waitingSince: open.waitingSince,
        now: endedAt,
      }),
    });
  }

  /** Fires once at the time, so an open surface pops the chat back with no reload. */
  private arm(chatId: string, until: number | null): void {
    this.timers.clear(chatId);
    if (until === SNOOZE_UNTIL_COMPLETE) {
      this.armLimit(chatId);
      return;
    }
    this.clearLimit(chatId);
    if (until === null) return;
    this.ensureSweep();
    this.timers.set(chatId, Math.max(0, until - this.host.now()), () => {
      // Timers count monotonic time: one can fire ahead of the wall clock.
      if (this.host.now() < until) return this.arm(chatId, until);
      this.wake(chatId);
    });
  }

  private ensureSweep(): void {
    this.sweep.every('sweep', SWEEP_MS, () => {
      let live = false;
      for (const chatId of this.timers.keys()) {
        const state = this.host.chatState.get(chatId);
        if (!state || state.snoozedUntil === null) continue;
        if (state.snoozedUntil <= this.host.now()) {
          this.timers.clear(chatId);
          this.lapse(chatId);
        } else {
          live = true;
        }
      }
      if (!live) this.sweep.clear('sweep');
    });
  }

  /**
   * A timed snooze reached its time. A chat whose goal is still pursued does not come back on the
   * clock: it carries on as "until done". A goal waiting on the user ends it now.
   */
  private lapse(chatId: string): void {
    const state = this.host.chatState.get(chatId);
    if (!state || state.snoozedUntil === null) return;
    const holdsForGoal =
      state.snoozedUntil !== SNOOZE_UNTIL_COMPLETE &&
      state.goal !== null &&
      state.goalProgress?.waitingOnUser !== true &&
      !isAskingQuestion(state);
    if (!holdsForGoal) {
      this.wake(chatId);
      return;
    }
    const open = openSnoozeRecord(state.snoozeRecords);
    if (open) this.replaceLast(chatId, state, { ...open, until: SNOOZE_UNTIL_COMPLETE });
    this.apply(chatId, state, SNOOZE_UNTIL_COMPLETE);
    this.host.logger.info({ chatId }, 'snooze time reached with a goal armed: held until done');
    this.host.emitState(chatId);
  }

  /**
   * End a snooze. `notifyWhy` (a goal-held snooze ending for a reason the user has not been told)
   * sends a notification after the state frame, so the server no longer sees the chat as snoozed.
   */
  wake(chatId: string, notifyWhy?: string): void {
    const state = this.host.chatState.get(chatId);
    if (!state || state.snoozedUntil === null) return;
    this.clearLimit(chatId);
    const endedAt = Math.min(this.host.now(), state.snoozedUntil);
    state.snoozedUntil = null;
    this.closeRecord(chatId, state, endedAt, false);
    this.persist(chatId, state);
    this.host.logger.info({ chatId }, 'snooze elapsed: chat returned to the active list');
    this.host.emitState(chatId);
    if (notifyWhy !== undefined) {
      this.host.events.emit({
        type: 'notify',
        chatId,
        message: `${state.name ?? 'A snoozed chat'} is back: ${notifyWhy}`,
      });
    }
  }

  /** The snooze a `patch_ask_human` ended, if it is still worth going back to. */
  restoreTarget(chatId: string): SnoozeRestore | null {
    const state = this.host.chatState.get(chatId);
    if (!state || state.snoozedUntil !== null) return null;
    const last = state.snoozeRecords[state.snoozeRecords.length - 1];
    if (!last || last.endedAt === null || last.outcome.kind !== 'waiting') return null;
    if (last.until !== SNOOZE_UNTIL_COMPLETE && last.until <= this.host.now()) return null;
    return { until: last.until, setId: last.setId, waitForSet: last.waitForSet === true };
  }

  /** An until-complete snooze only makes sense while there is work to wait for. */
  async resume(chatId: string, restore: SnoozeRestore): Promise<void> {
    if (restore.until === SNOOZE_UNTIL_COMPLETE && !this.host.pending.hasWorkToComplete(chatId)) {
      return;
    }
    await this.set(chatId, restore.until, {
      setId: restore.setId,
      ...(restore.waitForSet ? { waitForSet: true } : {}),
    });
  }

  /** A question or permission that woke a snoozed chat has been dealt with: back into the snooze. */
  resumeAfterAnswer(chatId: string): void {
    const state = this.host.chatState.get(chatId);
    if (!state || isAskingQuestion(state)) return;
    if (this.host.stateEvent.aggregateActivity(chatId) === 'awaiting-permission') return;
    const restore = this.restoreTarget(chatId);
    if (restore === null) return;
    void this.resume(chatId, restore).catch((err: unknown) =>
      this.host.events.backgroundFailure(chatId, 'could not return the chat to its snooze', err),
    );
  }
}
