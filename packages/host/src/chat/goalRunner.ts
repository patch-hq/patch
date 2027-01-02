import { randomUUID } from 'node:crypto';
import { goalUnderReview, isReservedSpecialThread } from '@patch/wire';
import { renderAgentStatement } from '../goalRender.js';
import { prompts } from '../promptStore.js';
import { buildGoalNote } from '../reminders.js';
import type { ChatPart } from './context.js';
import { GoalLog } from './goalLog.js';
import {
  applyGoalInput,
  beginsGoal,
  currentGoal,
  goalOpen,
  renderGoal,
  renderGoalSet,
  stepsUnderReview,
  withStep,
  type StoredGoalSet,
} from './goalSet.js';
import { listOf, withList } from './goalList.js';
import { applyVerdict, type Verdict } from './goalVerdict.js';
import { JudgeChats } from './judgeChats.js';
import { JudgeReads } from './judgeReads.js';

export type GoalRunnerHost = ChatPart<
  | 'chatLog'
  | 'delegates'
  | 'lifecycle'
  | 'pending'
  | 'sessionTurns'
  | 'intake'
  | 'permissionMode'
  | 'turnControl'
  | 'events'
  | 'running'
  | 'settings'
  | 'spawner'
  | 'watch'
  | 'wake',
  'goalModel'
>;

/** What the judge's verdict call is answered with: the tool shows `text` to the judge, as an error when `ok` is false. */
export interface VerdictReply {
  ok: boolean;
  text: string;
}

/** Who changes a goal, and what follows from it. */
export interface GoalSetBy {
  /** A restricted sender armed it from outside this chat. */
  restricted?: boolean | undefined;
  /** A person armed it: the turn before theirs does not restrict it. */
  person?: boolean | undefined;
  /** Nothing else is about to run the chat: one at rest is sent on to a step that is new to it. */
  start?: boolean | undefined;
}

/**
 * A chat's goal (spec/04 § Goals), written by a person, a job or the agent's own list. When a chat
 * with an open goal stops after a turn that completed, its judge chat is sent the agent's last
 * message and answers by calling `give_verdict`. This starts that review on the fact of the stop,
 * applies the verdict, and sends the agent on. Nothing here waits on a timer: a review starts at a
 * stop, ends at the verdict or when the judge chat comes to rest without one, and what it covered is
 * kept with the goal, so a restart neither repeats nor loses it.
 */
export class GoalRunner {
  private readonly log: GoalLog;
  readonly judges: JudgeChats;
  readonly reads: JudgeReads;

  constructor(private readonly host: GoalRunnerHost) {
    this.log = new GoalLog(host);
    this.judges = new JudgeChats(host, (judgeChatId, verdict) =>
      this.verdict(judgeChatId, verdict),
    );
    this.reads = new JudgeReads(host);
  }

  /** One more step at the goal's end: `/goal <text>`, and the goal text a message or a new chat brings. */
  async add(chatId: string, text: string, by?: GoalSetBy): Promise<void> {
    return this.set(chatId, withStep(this.host.chatState.require(chatId).goalSet, text), by);
  }

  /** Replace the chat's goal with `input`, keeping what each line it still has was, or clear it with `null`. */
  async set(
    chatId: string,
    input: Parameters<typeof applyGoalInput>[1] | null,
    by: GoalSetBy = {},
  ): Promise<void> {
    const { host } = this;
    const prev = host.chatState.require(chatId).goalSet;
    if (input === null) {
      if (prev === null) return;
      await this.judges.discard(prev.goals);
      host.lifecycle.changeChat(chatId, (s) => {
        s.goalSet = null;
        s.goalNotice = { goal: null };
        return { goalSet: null };
      });
      return;
    }
    const restricted =
      by.restricted === true ||
      (by.person
        ? host.chatState.require(chatId).restricted === true
        : host.permissionMode.restrictedNow(chatId));
    const next = heldBy(restricted, prev, applyGoalInput(prev, input, host.now()));
    const told = renderGoalSet(next);
    const step = currentGoal(next);
    const begins = step !== undefined && beginsGoal(prev, next);
    if (begins) {
      const where = { index: next.current, goals: next.goals.length, goal: step };
      this.log.started(chatId, where, buildGoalNote(told));
    }
    const stored = begins
      ? { ...next, checkedTurnId: host.turnControl.lastEnd(chatId)?.turnId ?? null }
      : next;
    await this.judges.discard(prev?.goals ?? [], next.goals);
    const starts = begins && by.start === true && host.pending.atRest(chatId);
    host.lifecycle.changeChat(chatId, (s) => {
      s.goalSet = stored;
      if (goalOpen(stored) && (prev === null || renderGoalSet(prev) !== told))
        s.goalNotice = { goal: told };
      return { goalSet: stored };
    });
    if (starts) this.nudge(chatId, 'started', step.title, step.title);
  }

  /**
   * The agent wrote its own list: it becomes the goal, or the lines under the step it is on
   * (`withList`). A subagent's stays its own: its work is judged by the chat that asked for it.
   */
  listWritten(chatId: string, args: unknown): void {
    const { host } = this;
    const state = host.chatState.get(chatId);
    if (!state || state.subagent !== undefined || isReservedSpecialThread(chatId)) return;
    const list = listOf(args);
    if (list === null) {
      host.logger.warn(
        { chatId },
        'the agent wrote a list in no known shape; its goal is unchanged',
      );
      return;
    }
    const prev = state.goalSet;
    const next = withList(prev, list, host.now());
    if (next === null && prev === null) return;
    if (next !== null && !goalOpen(prev))
      host.events.notice(chatId, goalSetText(next), { type: 'notice', text: goalSetText(next) });
    const restricted = host.permissionMode.restrictedNow(chatId);
    const stored = next === null ? null : heldBy(restricted, prev, next);
    host.lifecycle.changeChat(chatId, (s) => {
      s.goalSet = stored;
      return { goalSet: stored };
    });
    void this.judges
      .discard(prev?.goals ?? [], stored?.goals)
      .catch((err: unknown) => host.events.backgroundFailure(chatId, 'goal: clearing up', err));
  }

  /** The chat is going: its goal's judge chat goes with it. */
  retire(chatId: string): Promise<void> {
    return this.judges.discard(this.host.chatState.get(chatId)?.goalSet?.goals ?? []);
  }

  /** After a restart: a review that was running lost its judge's turn, so it is asked for again. */
  resume(chatIds: string[]): void {
    for (const chatId of chatIds) {
      const check = this.host.chatState.get(chatId)?.goalSet?.check;
      if (!check) continue;
      if (this.host.pending.atRest(chatId)) void this.begin(chatId, check.turnId);
      else this.save(chatId, (set) => ({ ...set, check: null }));
    }
  }

  /** The judge chat of the review in flight, or undefined when there is none. */
  reviewing(chatId: string): string | undefined {
    const set = this.host.chatState.get(chatId)?.goalSet;
    return set?.check ? (stepsUnderReview(set)[0]?.judgeChatId ?? undefined) : undefined;
  }

  /** The state of a chat changed. If it has stopped after new work, review its goal. */
  onState(chatId: string): void {
    const turnId = this.dueTurn(chatId);
    if (turnId !== null) void this.begin(chatId, turnId);
  }

  /**
   * The turn a review is due for, or null. One is due once the goal's chat has stopped after a
   * turn that completed (not a failure or a stop by the user), is at rest, and has not been checked for that turn.
   */
  private dueTurn(chatId: string): string | null {
    const { host } = this;
    const state = host.chatState.get(chatId);
    const set = state?.goalSet;
    if (!state || !set || !goalOpen(set) || set.check !== null) return null;
    if (isReservedSpecialThread(chatId) || state.status !== 'active') return null;
    const end = host.turnControl.lastEnd(chatId);
    if (end?.cause !== 'completed' || end.turnId === undefined) return null;
    if (end.turnId === set.checkedTurnId) return null;
    if (!host.pending.atRest(chatId)) return null;
    return end.turnId;
  }

  private async begin(chatId: string, turnId: string): Promise<void> {
    const { host } = this;
    this.save(chatId, (set) => ({ ...set, check: { turnId, startedAt: host.now() } }));
    try {
      const judgeChatId = await this.judges.ensure(chatId, host.chatState.require(chatId).goalSet!);
      const ids = new Set(
        stepsUnderReview(host.chatState.require(chatId).goalSet!).map((g) => g.id),
      );
      this.save(chatId, (set) => ({
        ...set,
        goals: set.goals.map((g) => (ids.has(g.id) ? { ...g, judgeChatId } : g)),
      }));
      this.ask(chatId, judgeChatId);
    } catch (err) {
      this.fail(chatId, err);
    }
    host.emitState(chatId);
  }

  /** Hands the judge the agent's last message. The send settles with the judge's whole turn; a failure of it is the review's. */
  private ask(chatId: string, judgeChatId: string): void {
    const state = this.host.chatState.require(chatId);
    const { check, restricted } = state.goalSet!;
    this.reads.begin(judgeChatId);
    void this.judges
      .send(judgeChatId, renderAgentStatement(state.lastMessages), restricted)
      .catch((err: unknown) => {
        if (this.host.chatState.get(chatId)?.goalSet?.check === check) this.fail(chatId, err);
      });
  }

  /** The judge's verdict. Refused, with what was wrong, while the judge's run is still open, so it can correct itself. */
  verdict(judgeChatId: string, verdict: Verdict): VerdictReply {
    const { host } = this;
    const chatId = host.delegates.parentOf(judgeChatId);
    const set = chatId === undefined ? undefined : host.chatState.get(chatId)?.goalSet;
    if (chatId === undefined || !set?.check || this.reviewing(chatId) !== judgeChatId) {
      return refused('no check is waiting for a verdict');
    }
    if (this.movedOn(chatId, set)) {
      this.endCheck(chatId, judgeChatId);
      return refused('the chat has moved on, so this check is void');
    }
    if (!this.reads.hasReadChat(judgeChatId)) {
      return refused(
        `this check has not read the working chat (${chatId}). Read it with patch_peek or patch_history, with a smaller limit if a read is refused`,
      );
    }
    const applied = applyVerdict(set, verdict, host.now());
    if ('error' in applied) return refused(applied.error);
    const { turnId } = set.check;
    const message = verdict.message?.trim() || undefined;
    const ended: StoredGoalSet = {
      ...applied.set,
      check: null,
      checkedTurnId: turnId,
      lastCheck: {
        at: host.now(),
        result: verdict.outcome,
        ...(message !== undefined ? { message } : {}),
      },
    };
    this.saveAs(chatId, ended);
    this.reads.end(judgeChatId);
    this.act(chatId, set, ended, verdict, judgeChatId);
    host.emitState(chatId);
    return { ok: true, text: prompts.text('goal.verdict.ack') };
  }

  private act(
    chatId: string,
    before: StoredGoalSet,
    after: StoredGoalSet,
    verdict: Verdict,
    judgeChatId: string,
  ): void {
    const at = (index: number) => ({
      index,
      goals: after.goals.length,
      goal: after.goals[index]!,
    });
    const last = after.goals
      .map((g, i) => g.complete && !before.goals[i]!.complete)
      .lastIndexOf(true);
    if (last !== -1) {
      const ran = after.endedAt === undefined ? null : after.endedAt - after.startedAt;
      this.log.met(chatId, at(last), judgeChatId, ran);
    }
    const { from } = goalUnderReview(after);
    const step = after.goals[from];
    if (step === undefined) return;
    const message = verdict.message?.trim() ?? '';
    switch (verdict.outcome) {
      case 'complete': {
        const told = prompts.render('goal.nudge.next', { goal: renderGoal(step) });
        this.log.started(chatId, at(from), told);
        return this.nudge(chatId, 'started', told, step.title);
      }
      case 'not_complete': {
        this.log.checked(chatId, at(from), 'not_complete', judgeChatId, message);
        const told = prompts.render('goal.nudge.not-met', {
          goal: renderGoal(step),
          reason: message,
          'check-in': '',
        });
        return this.nudge(chatId, 'continue', told, message);
      }
      case 'waiting':
        return this.log.checked(chatId, at(from), 'waiting', judgeChatId, message);
    }
  }

  /**
   * The judge chat came to rest. Held up by its provider (a usage limit, no connection), its turn is
   * still owed and the review goes on when that runs. Otherwise a review still open never got its
   * verdict: it is asked for once more, and a second silence is an error on the chat.
   */
  judgeSettled(judgeChatId: string): void {
    const { host } = this;
    const chatId = host.delegates.parentOf(judgeChatId);
    if (chatId === undefined || this.reviewing(chatId) !== judgeChatId) return;
    const set = host.chatState.require(chatId).goalSet!;
    if (this.movedOn(chatId, set)) this.endCheck(chatId, judgeChatId);
    else if (host.sessionTurns.waitOf(judgeChatId) !== undefined) host.emitState(chatId);
    else if (set.check!.askedAgain)
      this.fail(chatId, new Error('the judge stopped before deciding'));
    else {
      this.save(chatId, (s) => ({ ...s, check: { ...s.check!, askedAgain: true } }));
      this.ask(chatId, judgeChatId);
    }
  }

  /** The chat has taken another turn, or is busy again, since the review began. */
  private movedOn(chatId: string, set: StoredGoalSet): boolean {
    const end = this.host.turnControl.lastEnd(chatId);
    return (
      !this.host.pending.atRest(chatId) || (end !== undefined && end.turnId !== set.check!.turnId)
    );
  }

  /** A review that did not happen: the chat moved on, so nothing is said. */
  private endCheck(chatId: string, judgeChatId: string): void {
    this.reads.end(judgeChatId);
    this.save(chatId, (set) => ({ ...set, check: null }));
    this.host.emitState(chatId);
  }

  /** A review that could not be made is an error on the chat; the goal is reviewed again at the next stop. */
  private fail(chatId: string, err: unknown): void {
    const { host } = this;
    const judgeChatId = this.reviewing(chatId);
    if (!host.chatState.get(chatId)?.goalSet?.check) return;
    if (judgeChatId !== undefined) this.reads.end(judgeChatId);
    this.save(chatId, (s) => ({ ...s, check: null, checkedTurnId: s.check!.turnId }));
    host.events.backgroundFailure(chatId, 'the goal could not be reviewed', err);
    host.emitState(chatId);
  }

  private save(chatId: string, change: (set: StoredGoalSet) => StoredGoalSet): void {
    this.saveAs(chatId, change(this.host.chatState.require(chatId).goalSet!));
  }

  private saveAs(chatId: string, set: StoredGoalSet): void {
    this.host.lifecycle.changeChat(
      chatId,
      (s) => {
        s.goalSet = set;
        return { goalSet: set };
      },
      { touch: false, emit: false },
    );
  }

  /** The host continuing the goal on its own behalf, not the user (spec/09). `fromUser` stays unset, so a hidden chat stays hidden. */
  private nudge(
    chatId: string,
    kind: 'started' | 'continue',
    message: string,
    reason: string,
  ): void {
    void this.host.intake
      .sendInput({
        chatId,
        message,
        localId: randomUUID(),
        origin: 'machine',
        goalTrigger: { kind, reason },
        restricted: this.host.chatState.get(chatId)?.goalSet?.restricted === true,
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

/** A goal a restricted sender touched stays restricted for as long as it is open. */
const heldBy = (
  restricted: boolean,
  prev: StoredGoalSet | null,
  next: StoredGoalSet,
): StoredGoalSet =>
  restricted || (goalOpen(prev) && prev?.restricted === true)
    ? { ...next, restricted: true }
    : next;

const goalSetText = ({ goals }: StoredGoalSet): string =>
  `Goal set: ${goals.length} ${goals.length === 1 ? 'step' : 'steps'}`;

const refused = (problem: string): VerdictReply => ({
  ok: false,
  text: prompts.render('goal.verdict.refused', { problem }),
});
