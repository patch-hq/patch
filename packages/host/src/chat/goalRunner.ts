import { randomUUID } from 'node:crypto';
import {
  DEFAULT_GOAL_STRINGENCY,
  count,
  isReservedSpecialThread,
  strictnessFromSetting,
  type GoalSetInput,
  type GoalStrictness,
} from '@patch/wire';
import { renderAgentStatement } from '../goalRender.js';
import { prompts, type PromptStore } from '../promptStore.js';
import { buildGoalNote } from '../todos.js';
import type { ChatPart } from './context.js';
import { GoalLog } from './goalLog.js';
import { applyRuling, type Ruled, type Ruling } from './goalRuling.js';
import {
  applyGoalInput,
  beginsGoal,
  currentGoal,
  goalOpen,
  goalSetOf,
  renderGoal,
  type StoredGoalSet,
} from './goalSet.js';
import type { JudgeAsked } from '../context/capture.js';
import { KeyedTimers } from './keyedTimers.js';

export type GoalRunnerHost = ChatPart<
  | 'pending'
  | 'goalJudge'
  | 'contextCapture'
  | 'decisions'
  | 'lifecycle'
  | 'turnControl'
  | 'pump'
  | 'chatLog',
  'evaluateGoal' | 'goalStrictness'
>;

/**
 * Goals (spec/04 § Goals): when a chat with an open goal has stopped, a judge rules on the goal's
 * checklist. This starts the judge on that fact, lands its ruling, and sends the agent on to the next
 * step, the next goal or the user.
 */
export class GoalRunner {
  /** The last record a judgement was started for, per chat, and whether it is still out. Stops a second judge for the same record. */
  private readonly attempt = new Map<string, { seq: number; running: boolean }>();
  /** The high-water mark last found to hold only bookkeeping, so it is not read again. */
  private readonly quiet = new Map<string, number>();
  private readonly checkIns = new KeyedTimers();
  private readonly log: GoalLog;

  constructor(private readonly host: GoalRunnerHost) {
    this.log = new GoalLog(host);
  }

  dispose(): void {
    this.checkIns.dispose();
  }

  /** Archiving or deleting the chat: nothing of the goal's may fire into it later. */
  stop(chatId: string): void {
    this.checkIns.clear(chatId);
    this.attempt.delete(chatId);
  }

  /** After a restart: every open goal re-arms its check-in and is looked at once, since the stop that would have judged it may have passed. */
  resume(chatIds: string[]): void {
    for (const chatId of chatIds) {
      const set = this.host.chatState.get(chatId)?.goalSet;
      if (!goalOpen(set)) continue;
      this.armCheckIn(chatId, set!);
      this.onState(chatId);
    }
  }

  /** The strictness a goal made by the host starts with: Settings → Goals. */
  defaultStrictness(): GoalStrictness {
    return this.host.opts.goalStrictness?.() ?? strictnessFromSetting(DEFAULT_GOAL_STRINGENCY);
  }

  /** One prose goal: what `/goal <text>` and a job's or agent's plain goal text set. `null` clears. */
  setProse(chatId: string, text: string | null): Promise<void> {
    return this.set(
      chatId,
      text === null ? null : goalSetOf([{ text }], { strictness: this.defaultStrictness() }),
    );
  }

  /** Replace the chat's goals with `input`, or clear them with `null`. */
  async set(chatId: string, input: GoalSetInput | null): Promise<void> {
    const { host } = this;
    const state = host.chatState.require(chatId);
    const prev = state.goalSet;
    if (input === null) {
      if (prev === null) return;
      this.stop(chatId);
      host.lifecycle.changeChat(chatId, (s) => {
        s.goalSet = null;
        s.goalNotice = { goal: null };
        return { goalSet: null };
      });
      return;
    }
    const next = applyGoalInput(prev, input, host.now(), -1);
    const goal = currentGoal(next);
    const begins = goal !== undefined && beginsGoal(prev, next);
    if (begins) this.log.started(chatId, next.current, goal, buildGoalNote(renderGoal(goal)));
    const stored = {
      ...next,
      judgedThroughSeq: begins
        ? host.chatLog.recordedHighWater(chatId)
        : (prev?.judgedThroughSeq ?? -1),
    };
    this.armCheckIn(chatId, stored);
    host.lifecycle.changeChat(chatId, (s) => {
      s.goalSet = stored;
      if (begins) s.goalNotice = { goal: renderGoal(goal) };
      return { goalSet: stored };
    });
  }

  /** The state of a chat changed. If it has stopped with something new unjudged, judge it. */
  onState(chatId: string): void {
    const state = this.host.chatState.get(chatId);
    const set = state?.goalSet;
    if (!state || !set || !goalOpen(set) || !this.host.opts.evaluateGoal) return;
    if (isReservedSpecialThread(chatId) || state.status !== 'active') return;
    // A turn that ended in error is the person's to retry or continue: nothing automatic follows a failure.
    if (state.activity === 'errored') return;
    if (this.host.turnControl.holdsGoal(chatId) || !this.host.pending.stopped(chatId)) return;
    const seq = this.host.chatLog.recordedHighWater(chatId);
    const attempt = this.attempt.get(chatId);
    if (seq <= set.judgedThroughSeq || attempt?.seq === seq || this.quiet.get(chatId) === seq)
      return;
    // Only bookkeeping since the last judgement (a tool-run summary, the judge's own record):
    // nothing new to rule on.
    if (!this.movedSince(chatId, Math.max(set.judgedThroughSeq, attempt?.seq ?? -1))) {
      this.quiet.set(chatId, seq);
      return;
    }
    this.judge(chatId, set, seq);
  }

  /** Whether anything but bookkeeping has landed in the chat's log after `seq`. */
  private movedSince(chatId: string, seq: number): boolean {
    return this.host.chatLog
      .readEvents(chatId, seq + 1)
      .some(({ event }) => !JUDGE_BOOKKEEPING.has(event.type));
  }

  private judge(chatId: string, set: StoredGoalSet, seq: number): void {
    const evaluate = this.host.opts.evaluateGoal!;
    this.attempt.set(chatId, { seq, running: true });
    const input = this.host.goalJudge.build(chatId, set, { checkIn: this.checkInDue(set) });
    const report = (asked: JudgeAsked): void => {
      this.host.contextCapture.judgeAsked(chatId, asked);
    };
    void (async () => {
      try {
        const ruling = await evaluate(input, report);
        if (this.movedSince(chatId, seq) || this.host.turnControl.holdsGoal(chatId)) {
          this.host.logger.warn(
            { chatId },
            'goal ruling dropped: the chat moved on or was stopped while it was judged',
          );
          this.attempt.set(chatId, { seq, running: false });
          this.onState(chatId);
          return;
        }
        if (ruling === null) throw new Error('the goal judge gave no answer');
        this.land(chatId, ruling, true);
      } catch (err) {
        this.host.logger.warn({ chatId, err }, 'goal evaluation failed');
        this.fail(chatId, err instanceof Error ? err.message : String(err));
      } finally {
        const a = this.attempt.get(chatId);
        if (a?.seq === seq) this.attempt.set(chatId, { seq, running: false });
      }
    })();
  }

  /** A judge that cannot answer must not leave the goal silently unchecked: say so once; the next stop tries again. */
  private fail(chatId: string, why: string): void {
    this.declare(
      chatId,
      'report',
      `Goal is not being checked: the goal judge failed (${why}). The chat may stop without meeting its goal.`,
      [],
    );
  }

  /**
   * Act on a ruling: record it, move the set on, and tell the agent or the user what comes next.
   * `atStop` is a ruling on a chat that has stopped; an appeal lands while the agent is still running.
   */
  land(chatId: string, ruling: Ruling, atStop: boolean): Ruled {
    const { host } = this;
    const state = host.chatState.require(chatId);
    const set = state.goalSet;
    if (!set || !goalOpen(set)) throw new Error('This chat has no open goal.');
    const ruled = applyRuling(set, ruling, host.now());
    if ('error' in ruled) throw new Error(ruled.error);
    const statement = renderAgentStatement(state.lastMessages);
    if (ruled.outcome.kind !== 'ask') this.log.ruled(chatId, ruled, statement);
    const next = ruled.outcome.kind === 'met' ? currentGoal(ruled.set) : undefined;
    if (next !== undefined) this.log.started(chatId, ruled.set.current, next, renderGoal(next));
    const saved: StoredGoalSet = {
      ...ruled.set,
      judgedThroughSeq: atStop ? host.chatLog.recordedHighWater(chatId) : set.judgedThroughSeq,
    };
    host.lifecycle.changeChat(
      chatId,
      (s) => {
        s.goalSet = saved;
        return { goalSet: saved };
      },
      { touch: false, emit: false },
    );
    this.armCheckIn(chatId, saved);
    this.act(chatId, ruled, ruling, atStop);
    host.emitState(chatId);
    return ruled;
  }

  private act(chatId: string, ruled: Ruled, ruling: Ruling, atStop: boolean): void {
    const { outcome } = ruled;
    switch (outcome.kind) {
      case 'met': {
        const next = currentGoal(ruled.set);
        if (next === undefined) return;
        return this.nudge(
          chatId,
          'started',
          renderGoal(next),
          'Previous goal met. Starting the next goal in the sequence.',
        );
      }
      case 'impossible': {
        const unstarted = ruled.set.goals.length - ruled.index - 1;
        const tail =
          unstarted > 0
            ? ` The ${count(unstarted, 'goal')} after it ${unstarted === 1 ? 'was' : 'were'} not started.`
            : '';
        return this.declare(chatId, 'report', `Goal impossible: ${outcome.reason}${tail}`, []);
      }
      case 'needs_you':
        return this.declare(chatId, 'question', headline(outcome.lines), outcome.lines);
      case 'stalled':
        return this.declare(
          chatId,
          'question',
          `Goal stalled: ${outcome.lines.join('; ')}`,
          outcome.lines,
        );
      case 'ask':
        return this.nudge(chatId, 'question', outcome.question, outcome.question);
      case 'continue':
        if (atStop) {
          this.nudge(
            chatId,
            'continue',
            notMetMessage(
              renderGoal(ruled.goal),
              ruling.reason,
              ruling.onTrack === 'off_track' ? ruling.onTrackReason : undefined,
            ),
            ruling.reason,
          );
        }
    }
  }

  private checkInDue(set: StoredGoalSet): boolean {
    const every = set.checkInEvery;
    if (every === null) return false;
    return every.unit === 'turns'
      ? set.sinceCheckIn + 1 >= every.n
      : this.host.now() - set.lastCheckInAt >= every.n * 60_000;
  }

  /** The one timer: a timed check-in has no event of its own to wait for. It judges a chat that is already stopped; a running one is checked at its next stop. */
  private armCheckIn(chatId: string, set: StoredGoalSet): void {
    this.checkIns.clear(chatId);
    const every = set.checkInEvery;
    if (!goalOpen(set) || every?.unit !== 'minutes') return;
    const wait = set.lastCheckInAt + every.n * 60_000 - this.host.now();
    this.checkIns.set(chatId, wait, () => {
      const state = this.host.chatState.get(chatId);
      const current = state?.goalSet;
      if (!state || !current || !goalOpen(current) || !this.host.opts.evaluateGoal) return;
      if (state.status !== 'active' || this.host.turnControl.holdsGoal(chatId)) return;
      if (!this.host.pending.stopped(chatId) || this.attempt.get(chatId)?.running) return;
      this.judge(chatId, current, this.host.chatLog.recordedHighWater(chatId));
    });
  }

  private declare(
    chatId: string,
    kind: 'question' | 'report',
    text: string,
    items: string[],
  ): void {
    const shown =
      kind === 'report'
        ? this.host.lifecycle.declareReport(chatId, text)
        : Promise.resolve(
            void this.host.decisions.post(chatId, [
              { card: { kind: 'todo', title: text, items }, images: [] },
            ]),
          );
    void shown.catch((err: unknown) =>
      this.host.events.backgroundFailure(chatId, 'goal: showing what it needs failed', err),
    );
  }

  /** The host continuing the goal on its own behalf, not the user (spec/09). `fromUser` stays unset, so a hidden chat stays hidden. */
  private nudge(
    chatId: string,
    kind: 'started' | 'continue' | 'question',
    message: string,
    reason: string,
  ): void {
    void this.host.pump
      .sendInput({
        chatId,
        message,
        localId: randomUUID(),
        origin: 'machine',
        goalTrigger: { kind, reason },
      })
      .catch((err: unknown) =>
        this.host.events.backgroundFailure(
          chatId,
          `goal ${kind}: failed to send to the agent`,
          err,
        ),
      );
  }
}

/**
 * Entries written after a chat stops that are not the chat moving on: a summary of the tools a
 * turn ran, the judge's own record of what it was asked, and what the agent received.
 */
const JUDGE_BOOKKEEPING: ReadonlySet<string> = new Set([
  'chat.tool_run_summary',
  'chat.judge_ruling',
  'chat.context',
]);

const headline = (lines: string[]): string =>
  lines.length === 1 ? lines[0]! : `${count(lines.length, 'thing')} need you`;

/** An off-track check-in is the agent's to act on, not the user's: it rides on the nudge. */
export function notMetMessage(
  condition: string,
  reason: string,
  offTrack?: string,
  store: PromptStore = prompts,
): string {
  return store.render('goal.nudge.not-met', {
    goal: condition,
    reason,
    'check-in':
      offTrack === undefined ? '' : store.render('goal.nudge.off-track', { reason: offTrack }),
  });
}
