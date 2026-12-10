import { randomUUID } from 'node:crypto';
import {
  DEFAULT_GOAL_REFUSAL_LIMIT,
  isReservedSpecialThread,
  type ReminderEvery,
} from '@patch/wire';
import type { ChatState } from '../chatState.js';
import { renderAgentStatement, type GoalAppeal, type GoalEvalResult } from '../goalEval.js';
import type { ChatPart } from './context.js';
import type { JudgeBase } from './goalJudgeInput.js';
import { KeyedTimers } from './keyedTimers.js';
import { sameEvery } from './lifecycle.js';
import { count } from '@patch/wire';

export const DEFAULT_GOAL_CHECK_IN: ReminderEvery = { unit: 'minutes', n: 120 };
const WATCH_POLL_MS = 15_000;
const NOT_MET_PREFIX = '[goal: not met]';

/** What surrounds a goal (spec/04 § Goals): the goals after it and its two cadences. */
export interface GoalPlan {
  then?: string[];
  remindEvery?: ReminderEvery | null;
  checkInEvery?: ReminderEvery | null;
}

type Plan = Required<GoalPlan>;
type Ruling = { verdict: string; reason: string };
type FinalRuling = GoalEvalResult & { verdict: 'met' | 'impossible' };
type ClaimResult = { accepted: boolean; verdict?: string; reason: string };

export type GoalRunnerHost = ChatPart<
  | 'pending'
  | 'goalJudge'
  | 'lifecycle'
  | 'snooze'
  | 'turnControl'
  | 'recovery'
  | 'permissions'
  | 'stateEvent'
  | 'pump',
  'evaluateGoal' | 'goalWatchPollMs'
>;

const sameQueue = (a: string[], b: string[]) =>
  a.length === b.length && a.every((g, i) => g === b[i]);

/**
 * Goals (spec/04 § Goals): after each settled turn a judge rules on the chat's goal. This
 * orchestrates the rulings: holding the goal, nudging the agent, and moving on to the next goal.
 */
export class GoalRunner {
  /** Judgements still running per chat: a slow one can overlap the next turn's. */
  private readonly inFlight = new Map<string, number>();
  /** Bumped by every ruling that starts or lands, so an older judgement in flight knows it is stale. */
  private readonly rulingGen = new Map<string, number>();
  private readonly failures = new Map<string, number>();
  private readonly lastRuling = new Map<string, Ruling>();
  private readonly deferLogged = new Set<string>();
  private readonly pollTimers = new KeyedTimers();
  private readonly holdTimers = new KeyedTimers();
  private refusalLimit = DEFAULT_GOAL_REFUSAL_LIMIT;

  constructor(private readonly host: GoalRunnerHost) {}

  dispose(): void {
    this.pollTimers.dispose();
    this.holdTimers.dispose();
  }

  setRefusalLimit(limit: number): void {
    this.refusalLimit = limit;
  }

  /** Work the goal still has pending of its own: a judgement, a poll, or a timed hold. */
  workArmed(chatId: string): boolean {
    return this.inFlight.has(chatId) || this.pollTimers.has(chatId) || this.holdTimers.has(chatId);
  }

  /** A judgement is deferred on running background work and a poll will re-check it. */
  pollArmed(chatId: string): boolean {
    return this.pollTimers.has(chatId);
  }

  /** Archiving or deleting the chat: nothing of the goal's may fire into it later. */
  stop(chatId: string): void {
    this.pollTimers.clear(chatId);
    this.holdTimers.clear(chatId);
    this.deferLogged.delete(chatId);
  }

  /** A bare user stop holds the goal until the next turn, so the poll must not restart the chat. */
  pauseForStop(chatId: string): void {
    const state = this.host.chatState.get(chatId);
    if (state?.goal !== null && state?.goalProgress) this.pollTimers.clear(chatId);
  }

  /** Set (or clear, with `null`) the goal. A new goal starts fresh counters; `lastGoal` is written only when one resolves. */
  async setGoal(chatId: string, goal: string | null, plan: GoalPlan = {}): Promise<void> {
    const state = this.host.chatState.require(chatId);
    const then = goal === null ? [] : (plan.then ?? []);
    const remindEvery = goal === null ? null : (plan.remindEvery ?? null);
    const checkInEvery =
      goal === null
        ? null
        : plan.checkInEvery === undefined
          ? DEFAULT_GOAL_CHECK_IN
          : plan.checkInEvery;
    if (
      state.goal === goal &&
      sameQueue(state.goalQueue, then) &&
      sameEvery(state.goalReminderEvery, remindEvery) &&
      sameEvery(state.goalCheckInEvery, checkInEvery)
    ) {
      this.host.emitState(chatId);
      return;
    }
    this.armGoal(chatId, goal, { then, remindEvery, checkInEvery });
  }

  /** Put `goal` in force with fresh counters, the agent told on its next turn. The old goal's poll goes with it. */
  private armGoal(chatId: string, goal: string | null, plan: Plan): void {
    this.pollTimers.clear(chatId);
    this.host.lifecycle.changeChat(chatId, (state, now) => {
      this.applyGoal(state, goal, plan, now);
      state.goalReminderTurnsSince = 0;
      state.goalReminderLastAt = now;
      state.goalCheckInTurnsSince = 0;
      state.goalCheckInLastAt = now;
      state.goalNotice = { goal };
      return {
        ...goalMeta(goal, plan),
        goalReminderLastAt: now,
        goalCheckInLastAt: now,
      };
    });
  }

  private applyGoal(state: ChatState, goal: string | null, plan: Plan, now: number): void {
    state.goal = goal;
    state.goalQueue = plan.then;
    state.goalReminderEvery = plan.remindEvery;
    state.goalCheckInEvery = plan.checkInEvery;
    state.goalRefusalStreak = 0;
    state.goalProgress =
      goal === null
        ? null
        : {
            startedAt: now,
            turnsEvaluated: 0,
            tokensSpent: 0,
            lastVerdict: null,
            lastReason: null,
          };
  }

  /**
   * The agent asks to end its own goal as `met` or `impossible`. The judge is asked the same
   * question with the claim in front of it and the goal ends only if it agrees. A judge that
   * cannot answer refuses the claim.
   */
  async claimOutcome(
    chatId: string,
    claimed: 'met' | 'impossible',
    claim: string,
  ): Promise<ClaimResult> {
    const ready = this.judgeReady(
      chatId,
      'No goal judge is configured, so the goal cannot be ended.',
    );
    if (!ready.ok) return ready.refusal;
    const { state, condition, evaluator } = ready;
    const base: JudgeBase = {
      ...this.host.goalJudge.build(chatId, condition),
      agentStatement:
        `The agent is asking to end the goal as "${claimed}" and says: ${claim}\n` +
        'The transcript may not yet include its latest tool calls. Judge the claim yourself: ' +
        `answer "${claimed}" only if it is really true, otherwise answer not_met.\n\n` +
        renderAgentStatement(state.lastMessages),
    };
    const first = await evaluator({ chatId, ...base });
    const result = first ? await this.reviewImpossible(chatId, first, base) : null;
    if (result === null) {
      return {
        accepted: false,
        reason: 'The goal judge gave no answer, so the goal was not ended. Try again.',
      };
    }
    if (claimed === 'impossible' && result.verdict === 'blocked') {
      this.supersede(chatId);
      this.settle(chatId, condition, base.turnsEvaluated, result);
      return {
        accepted: false,
        verdict: 'blocked',
        reason: `The goal is not impossible, it is waiting on the user: ${result.reason}`,
      };
    }
    if (result.verdict !== claimed) {
      return { accepted: false, verdict: result.verdict, reason: result.reason };
    }
    this.supersede(chatId);
    this.settle(chatId, condition, base.turnsEvaluated, result);
    return { accepted: true, verdict: result.verdict, reason: result.reason };
  }

  /**
   * The agent disputes the latest ruling. The judge checks the evidence and rules again; when it
   * agrees the verdict is applied as if it had come at a turn's settle. Appeals may repeat.
   */
  async appealRuling(chatId: string, appeal: Omit<GoalAppeal, 'previous'>): Promise<ClaimResult> {
    const ready = this.judgeReady(chatId, 'No goal judge is configured, so nothing was checked.');
    if (!ready.ok) return ready.refusal;
    const { condition, evaluator } = ready;
    const base = this.host.goalJudge.build(chatId, condition);
    const argued = `The agent argues for "${appeal.verdict}": ${appeal.argument}`;
    this.host.events.notice(chatId, `[goal appeal: appealed]\n${argued}`, {
      type: 'goal_appeal',
      result: 'appealed',
      reason: argued,
    });
    const result = await evaluator({
      chatId,
      ...base,
      appeal: { ...appeal, previous: this.lastRuling.get(chatId) ?? null },
    });
    if (result === null) {
      return {
        accepted: false,
        reason: 'The goal judge gave no answer, so the ruling stands. Try the appeal again.',
      };
    }
    const accepted = result.verdict === appeal.verdict;
    const ruled = accepted ? 'accepted' : 'rejected';
    this.host.events.notice(chatId, `[goal appeal: ${ruled}]\n${result.reason}`, {
      type: 'goal_appeal',
      result: ruled,
      reason: result.reason,
    });
    if (!accepted) {
      return {
        accepted: false,
        verdict: result.verdict,
        reason: `Appeal rejected (the judge rules ${result.verdict}): ${result.reason}`,
      };
    }
    this.supersede(chatId);
    this.settle(chatId, condition, base.turnsEvaluated, result);
    return { accepted: true, verdict: result.verdict, reason: result.reason };
  }

  /** A newer ruling is starting or has landed: any judgement already in flight is about an older turn. */
  private supersede(chatId: string): number {
    const gen = (this.rulingGen.get(chatId) ?? 0) + 1;
    this.rulingGen.set(chatId, gen);
    return gen;
  }

  private judgeReady(chatId: string, noJudge: string) {
    const state = this.host.chatState.require(chatId);
    if (state.goal === null) {
      return { ok: false as const, refusal: refuse('This chat has no goal set.') };
    }
    const evaluator = this.host.opts.evaluateGoal;
    if (!evaluator) return { ok: false as const, refusal: refuse(noJudge) };
    return { ok: true as const, state, condition: state.goal, evaluator };
  }

  /**
   * The agent itself says it needs the user (`patch_ask_human`): the goal is held as if the judge
   * had said `blocked`. With `resumeAt` the hold also lifts at that time and the agent is sent back to work.
   */
  holdForUser(chatId: string, resumeAt?: number): void {
    const state = this.host.chatState.get(chatId);
    if (!state || state.goal === null || !state.goalProgress) return;
    state.goalProgress = { ...state.goalProgress, waitingOnUser: true, waitingOnOthers: false };
    this.holdTimers.clear(chatId);
    if (resumeAt !== undefined) {
      this.holdTimers.set(chatId, resumeAt - this.host.now(), () => {
        const s = this.host.chatState.get(chatId);
        if (!s || s.goal === null || !s.goalProgress?.waitingOnUser) return;
        s.goalProgress = { ...s.goalProgress, waitingOnUser: false };
        this.host.emitState(chatId);
        if (this.host.stateEvent.isRunning(chatId)) return;
        this.nudge(
          chatId,
          buildNotMetMessage(s.goal, 'The time you were waiting for has passed. Carry on.'),
          'The time you were waiting for has passed. Carry on.',
          'goal timed hold: resume failed to send',
        );
      });
    }
    this.host.emitState(chatId);
  }

  /** The ask the goal was held on is answered: the hold lifts even if the answer's turn queues behind a running one. */
  releaseUserHold(chatId: string): void {
    this.holdTimers.clear(chatId);
    const state = this.host.chatState.get(chatId);
    if (state?.goalProgress?.waitingOnUser) {
      state.goalProgress = { ...state.goalProgress, waitingOnUser: false };
    }
  }

  /** A turn is starting, so a goal held (by a stop, a question or background work) is live again. */
  turnStarted(chatId: string): void {
    const state = this.host.chatState.get(chatId);
    const progress = state?.goalProgress;
    if (state && progress && (progress.waitingOnUser || progress.waitingOnOthers)) {
      // The goal's "waiting on you" question is answered once the goal runs again.
      if (progress.waitingOnUser && state.declaredStatus?.kind === 'question') {
        state.declaredStatus = null;
        state.statusKind = null;
        state.statusSummary = null;
        this.host.metaStore.update(chatId, (m) => ({
          ...m,
          declaredStatus: null,
          updatedAt: m.updatedAt,
        }));
      }
      state.goalProgress = { ...progress, waitingOnUser: false, waitingOnOthers: false };
    }
    this.holdTimers.clear(chatId);
  }

  /**
   * A restart loses the poll a deferred judgement relied on, and with the turn long settled
   * nothing would call `evaluate` again: re-arm it for every active-goal chat waiting on background work.
   */
  resumeDeferred(chatIds: string[]): void {
    for (const chatId of chatIds) {
      const state = this.host.chatState.get(chatId);
      if (!state || state.goal === null || state.status !== 'active') continue;
      if (this.host.recovery.isOwed(chatId)) continue;
      if (!this.host.pending.awaitingOutside(chatId)) continue;
      this.armPoll(chatId);
    }
  }

  /** Judge the goal against the turn that just settled; fire-and-forget. */
  evaluate(chatId: string): void {
    const evaluator = this.host.opts.evaluateGoal;
    const state = this.host.chatState.get(chatId);
    if (!evaluator || !state || state.goal === null || isReservedSpecialThread(chatId)) return;
    if (this.host.turnControl.holdsGoal(chatId)) return;
    if (state.status !== 'active') {
      this.host.logger.warn(
        { chatId, status: state.status },
        'goal evaluation skipped: chat is not active',
      );
      return;
    }
    if (this.deferredOnBackgroundWork(chatId, state)) {
      this.armPoll(chatId);
      return;
    }
    if (this.deferLogged.delete(chatId)) {
      this.host.logger.warn({ chatId }, 'goal evaluation unblocked; evaluating now');
    }
    const condition = state.goal;
    const base = this.host.goalJudge.build(chatId, condition);
    const every = state.goalCheckInEvery;
    const checkIn =
      every !== null &&
      (every.unit === 'turns'
        ? state.goalCheckInTurnsSince + 1 >= every.n
        : this.host.now() - state.goalCheckInLastAt >= every.n * 60_000);
    const gen = this.supersede(chatId);
    this.inFlight.set(chatId, (this.inFlight.get(chatId) ?? 0) + 1);
    void (async () => {
      try {
        const result = await evaluator({ chatId, ...base, ...(checkIn ? { checkIn: true } : {}) });
        const reviewed = result ? await this.reviewImpossible(chatId, result, base) : null;
        // A later turn settled (or a claim landed) while the judge thought: its ruling stands instead.
        if (this.rulingGen.get(chatId) !== gen) {
          this.host.logger.warn({ chatId }, 'goal ruling dropped: a newer turn is being judged');
          return;
        }
        this.settle(chatId, condition, base.turnsEvaluated, reviewed);
      } catch (err) {
        this.host.logger.warn({ chatId, err }, 'goal evaluation failed');
        this.noteFailure(chatId, err instanceof Error ? err.message : String(err));
      } finally {
        const left = (this.inFlight.get(chatId) ?? 1) - 1;
        if (left > 0) this.inFlight.set(chatId, left);
        else this.inFlight.delete(chatId);
        // A verdict that left the goal open and queued nothing leaves the chat stranded.
        this.host.snooze.watchForStranded(chatId);
      }
    })();
  }

  /**
   * A running delegate or watch is work the chat is waiting on: judging now would call an idle
   * parent done while it is in flight. A due time check-in is not held back by it (a watcher
   * that never ends must not stop the goal being checked), but a pending permission still is.
   * A deferral is logged once per episode.
   */
  private deferredOnBackgroundWork(chatId: string, state: ChatState): boolean {
    const { watches, delegates, oneShotWake: wakes } = this.host.pending.describe(chatId);
    const pendingPermission = this.host.permissions.hasPending(chatId);
    const every = state.goalCheckInEvery;
    const checkInDue =
      every !== null &&
      every.unit === 'minutes' &&
      this.host.now() - state.goalCheckInLastAt >= every.n * 60_000;
    const running = watches > 0 || delegates || wakes;
    const counts = { runningWatches: watches, runningDelegates: delegates, pendingWake: wakes };
    if (running && checkInDue && !pendingPermission) {
      this.host.logger.warn(
        { chatId, ...counts },
        'goal check-in due: evaluating despite background work',
      );
      return false;
    }
    if (!running && !pendingPermission) return false;
    if (!this.deferLogged.has(chatId)) {
      this.deferLogged.add(chatId);
      const waitingOn = [
        watches > 0 ? 'a running patch_watch task' : null,
        delegates ? 'a running delegated agent' : null,
        wakes ? 'a scheduled wake' : null,
        pendingPermission ? 'a pending permission request' : null,
      ]
        .filter(Boolean)
        .join(' and ');
      this.host.logger.warn(
        { chatId, ...counts, pendingPermission },
        `goal evaluation deferred: waiting on ${waitingOn}; re-checking until it clears`,
      );
    }
    return true;
  }

  /** An "impossible" verdict is checked a second time: when the only obstacle is the user, it becomes `blocked`. */
  private async reviewImpossible(
    chatId: string,
    result: GoalEvalResult,
    base: JudgeBase,
  ): Promise<GoalEvalResult | null> {
    const evaluator = this.host.opts.evaluateGoal;
    if (result.verdict !== 'impossible' || !evaluator) return result;
    const review = await evaluator({
      chatId,
      ...base,
      reviewImpossible: { reason: result.reason },
    });
    if (review === null) return null;
    return review.verdict === 'blocked'
      ? { ...result, verdict: 'blocked', reason: review.reason }
      : result;
  }

  /** A judge that cannot answer must not leave the goal silently unchecked: say so once it fails twice running. */
  private noteFailure(chatId: string, why: string): void {
    const n = (this.failures.get(chatId) ?? 0) + 1;
    this.failures.set(chatId, n);
    if (n !== 2) return;
    this.declare(
      chatId,
      'report',
      `Goal is not being checked: the goal judge failed ${n} turns running (${why}). The chat may stop without meeting its goal.`,
      'goal judge failure: declareStatus failed',
      { quietIfSnoozed: true },
    );
  }

  /** Re-check once this chat's background work finishes. */
  private armPoll(chatId: string): void {
    if (this.pollTimers.has(chatId)) return;
    this.pollTimers.set(chatId, this.host.opts.goalWatchPollMs ?? WATCH_POLL_MS, () => {
      if (this.host.chatState.get(chatId)?.goal != null) this.evaluate(chatId);
    });
  }

  /** Act on the judge's ruling. A null (failure) leaves the goal as it was; a stale ruling is dropped. */
  private settle(
    chatId: string,
    condition: string,
    turnsEvaluated: number,
    result: GoalEvalResult | null,
  ): void {
    const state = this.host.chatState.get(chatId);
    if (!state || state.goal !== condition) return;
    if (state.status !== 'active') {
      this.host.logger.warn(
        { chatId, status: state.status },
        'goal verdict dropped: chat not active (goal stays set but nothing re-checks until the chat is active and a turn settles)',
      );
      return;
    }
    if (this.host.turnControl.holdsGoal(chatId)) return;
    if (result === null) {
      this.host.logger.warn({ chatId }, 'goal evaluation produced nothing; trying again next turn');
      this.noteFailure(chatId, 'the judge gave no answer');
      return;
    }
    this.failures.delete(chatId);
    this.lastRuling.set(chatId, { verdict: result.verdict, reason: result.reason });
    this.recordProgress(chatId, state, turnsEvaluated, result);
    switch (result.verdict) {
      case 'waiting':
        return this.holdWaiting(chatId, state);
      case 'blocked':
        return this.holdBlocked(chatId, state, result.reason);
      case 'refused':
      case 'not_met':
        return this.notMet(chatId, state, condition, result);
      default:
        return this.finish(chatId, state, condition, turnsEvaluated, result as FinalRuling);
    }
  }

  private recordProgress(
    chatId: string,
    state: ChatState,
    turnsEvaluated: number,
    result: GoalEvalResult,
  ): void {
    const now = this.host.now();
    const progress = state.goalProgress;
    const open = ['not_met', 'refused', 'blocked', 'waiting'].includes(result.verdict);
    state.goalProgress = {
      startedAt: progress?.startedAt ?? now,
      turnsEvaluated,
      tokensSpent: progress?.tokensSpent ?? 0,
      lastVerdict: open ? 'not_met' : null,
      lastReason: result.reason,
      ...(progress?.lastCheckIn !== undefined ? { lastCheckIn: progress.lastCheckIn } : {}),
    };
    if (state.goalCheckInEvery !== null) state.goalCheckInTurnsSince += 1;
    if (result.onTrack === undefined || result.onTrackReason === undefined) return;
    state.goalCheckInTurnsSince = 0;
    state.goalCheckInLastAt = now;
    this.host.metaStore.update(chatId, (m) => ({ ...m, goalCheckInLastAt: now }));
    state.goalProgress.lastCheckIn = {
      at: now,
      status: result.onTrack,
      reason: result.onTrackReason,
    };
    if (result.onTrack === 'off_track' && result.verdict !== 'met') {
      this.declare(
        chatId,
        'report',
        `Goal check-in: off track. ${result.onTrackReason}`,
        'goal check-in: declareStatus failed',
        { quietIfSnoozed: true },
      );
    }
  }

  /** Waiting on an outside party, not the user: no question, no notification, judged again at the next settle. */
  private holdWaiting(chatId: string, state: ChatState): void {
    state.goalRefusalStreak = 0;
    state.goalProgress = { ...state.goalProgress!, waitingOnOthers: true, waitingOnUser: false };
    this.host.emitState(chatId);
  }

  /** The agent needs something only the user can give: hold the goal and put the chat in front of them as a question. */
  private holdBlocked(chatId: string, state: ChatState, reason: string): void {
    state.goalRefusalStreak = 0;
    // A watch, agent or wake the chat set itself will wake it on its own: nothing for the user to do.
    if (this.host.pending.awaitingOutside(chatId)) {
      this.host.emitState(chatId);
      return;
    }
    state.goalProgress = { ...state.goalProgress!, waitingOnUser: true };
    this.host.emitState(chatId);
    this.declare(
      chatId,
      'question',
      `Goal waiting on you: ${reason}`,
      'goal waiting on user: declareStatus failed',
    );
  }

  private notMet(
    chatId: string,
    state: ChatState,
    condition: string,
    result: GoalEvalResult,
  ): void {
    if (result.verdict === 'refused') {
      state.goalRefusalStreak += 1;
      if (state.goalRefusalStreak >= this.refusalLimit) {
        // Deadlock: the agent keeps declining. Stop pushing and put the chat in front of the user.
        state.goalRefusalStreak = 0;
        this.host.emitState(chatId);
        this.declare(
          chatId,
          'report',
          `Goal deadlocked: the agent declined ${this.refusalLimit} times running. ${result.reason}`,
          'goal deadlock guard: declareStatus failed',
        );
        this.host.snooze.wake(chatId);
        this.host.logger.warn(
          { chatId, limit: this.refusalLimit },
          'goal deadlock guard tripped; chat surfaced instead of pushed',
        );
        return;
      }
    } else {
      state.goalRefusalStreak = 0;
    }
    this.host.emitState(chatId);
    // A running turn is not stopping; the goal is re-evaluated when it settles.
    if (this.host.stateEvent.isRunning(chatId)) return;
    this.nudge(
      chatId,
      buildNotMetMessage(condition, result.reason),
      result.reason,
      'goal not-met resubmit failed to send',
    );
  }

  /**
   * `met` or `impossible` ends the goal: record it for the chat header and add a quiet transcript
   * marker. `met` starts the next queued goal with the same cadences; `impossible` stops the
   * sequence. Emits once, after the next goal is armed, so a sequence never shows a goalless
   * moment and an until-complete snooze does not wake between goals.
   */
  private finish(
    chatId: string,
    state: ChatState,
    condition: string,
    turnsEvaluated: number,
    result: FinalRuling,
  ): void {
    const { startedAt, tokensSpent } = state.goalProgress!;
    const upcoming = result.verdict === 'met' ? state.goalQueue : [];
    const unstarted = result.verdict === 'met' ? 0 : state.goalQueue.length;
    const carried = { remindEvery: state.goalReminderEvery, checkInEvery: state.goalCheckInEvery };
    const now = this.host.now();
    this.host.lifecycle.changeChat(
      chatId,
      () => {
        const none: Plan = { then: [], remindEvery: null, checkInEvery: null };
        this.applyGoal(state, null, none, now);
        state.lastGoal = {
          condition,
          startedAt,
          endedAt: now,
          turns: turnsEvaluated,
          tokens: tokensSpent,
          outcome: result.verdict,
          reason: result.reason,
        };
        return { ...goalMeta(null, none), lastGoal: state.lastGoal };
      },
      { emit: false },
    );
    this.host.events.emit({
      type: 'chat.message',
      chatId,
      role: 'system',
      content: `[goal: ${result.verdict}]\n${result.reason}`,
      line: { type: 'goal_outcome', outcome: result.verdict, reason: result.reason },
      seq: this.host.events.nextSeq(chatId),
      createdAt: now,
    });
    const [next, ...rest] = upcoming;
    if (next === undefined) this.host.emitState(chatId);
    if (result.verdict === 'impossible') {
      const tail =
        unstarted > 0
          ? ` The ${count(unstarted, 'goal')} queued after it ${unstarted === 1 ? 'was' : 'were'} not started.`
          : '';
      this.declare(
        chatId,
        'report',
        `Goal impossible: ${result.reason}${tail}`,
        'goal impossible: declareStatus failed',
      );
    }
    if (next === undefined) return;
    this.armGoal(chatId, next, { then: rest, ...carried });
    if (this.host.stateEvent.isRunning(chatId)) return;
    this.nudge(
      chatId,
      next,
      'Previous goal met. Starting the next goal in the sequence.',
      'goal sequence: next goal failed to send',
    );
  }

  private declare(
    chatId: string,
    kind: 'question' | 'report',
    text: string,
    failure: string,
    opts?: { quietIfSnoozed?: boolean },
  ): void {
    void this.host.lifecycle
      .declareStatus(chatId, kind, text, opts)
      .catch((err: unknown) => this.host.events.backgroundFailure(chatId, failure, err));
  }

  /** The host continuing the goal on its own behalf, not the user (spec/09). `fromUser` stays unset, so a hidden chat stays hidden. */
  private nudge(chatId: string, message: string, reason: string, failure: string): void {
    void this.host.pump
      .sendInput({
        chatId,
        message,
        localId: randomUUID(),
        origin: 'machine',
        goalTrigger: { reason },
      })
      .catch((err: unknown) => this.host.events.backgroundFailure(chatId, failure, err));
  }
}

const refuse = (reason: string): ClaimResult => ({ accepted: false, reason });

function buildNotMetMessage(condition: string, reason: string): string {
  return `${NOT_MET_PREFIX}\nGoal: ${condition}\n\n${reason}`;
}

function goalMeta(goal: string | null, plan: Plan) {
  return {
    goal,
    goalQueue: plan.then,
    goalReminderEvery: plan.remindEvery,
    goalCheckInEvery: plan.checkInEvery,
  };
}
