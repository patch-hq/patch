import { randomUUID } from 'node:crypto';
import { isReservedSpecialThread, type GoalVerdict } from '@patch/wire';
import { renderAgentStatement } from '../goalRender.js';
import { prompts } from '../promptStore.js';
import { buildGoalNote } from '../todos.js';
import type { ChatPart } from './context.js';
import { GoalLog } from './goalLog.js';
import {
  applyGoalInput,
  beginsGoal,
  currentGoal,
  goalOpen,
  goalSetOf,
  renderGoal,
  type StoredGoalSet,
} from './goalSet.js';
import { applyVerdict, type Verdict } from './goalVerdict.js';
import { JudgeChats } from './judgeChats.js';
import { JudgeReads } from './judgeReads.js';

export type GoalRunnerHost = ChatPart<
  | 'chatLog'
  | 'delegates'
  | 'lifecycle'
  | 'pending'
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

/**
 * Goals (spec/04 § Goals): when a chat with an open goal stops after a turn that completed, its
 * goal's judge chat is sent the agent's last message and answers by calling `give_verdict`. This
 * starts that check on the fact of the stop, applies the verdict, and sends the agent on to the
 * next step or the next goal. Nothing here waits on a timer: a check starts at a stop, ends at the
 * verdict or when the judge chat comes to rest without one, and what a check covered is kept on the
 * goal set, so a restart neither repeats nor loses it.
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

  /** One goal: what `/goal <text>` and a job's or agent's plain goal text set. `null` clears. */
  setProse(
    chatId: string,
    text: string | null,
    restricted?: boolean,
    byPerson?: boolean,
  ): Promise<void> {
    return this.set(chatId, text === null ? null : goalSetOf([{ text }]), restricted, byPerson);
  }

  /** Replace the chat's goals with `input`, or clear them with `null`. */
  async set(
    chatId: string,
    input: Parameters<typeof applyGoalInput>[1] | null,
    /** A restricted sender armed it from outside this chat. */
    sentRestricted?: boolean,
    /** A person armed it: the turn before theirs does not restrict it. */
    byPerson?: boolean,
  ): Promise<void> {
    const { host } = this;
    const prev = host.chatState.require(chatId).goalSet;
    if (input === null) {
      if (prev === null) return;
      await this.judges.discard(prev.goals.flatMap((g) => g.judgeChatId ?? []));
      host.lifecycle.changeChat(chatId, (s) => {
        s.goalSet = null;
        s.goalNotice = { goal: null };
        return { goalSet: null };
      });
      return;
    }
    // Rewriting an open goal keeps its restriction: only clearing the goal ends it.
    const restricted =
      sentRestricted === true ||
      (byPerson
        ? host.chatState.require(chatId).restricted === true
        : host.permissionMode.restrictedNow(chatId)) ||
      (goalOpen(prev) && prev?.restricted === true);
    const next: StoredGoalSet = {
      ...applyGoalInput(prev, input, host.now()),
      ...(restricted ? { restricted: true as const } : {}),
    };
    const goal = currentGoal(next);
    const begins = goal !== undefined && beginsGoal(prev, next);
    if (begins) {
      const where = { index: next.current, goals: next.goals.length, goal };
      this.log.started(chatId, where, buildGoalNote(renderGoal(goal)));
    }
    const stored = begins
      ? { ...next, checkedTurnId: host.turnControl.lastEnd(chatId)?.turnId ?? null }
      : next;
    const kept = new Set(next.goals.map((g) => g.id));
    await this.judges.discard(
      (prev?.goals ?? []).flatMap((g) => (kept.has(g.id) ? [] : (g.judgeChatId ?? []))),
    );
    host.lifecycle.changeChat(chatId, (s) => {
      s.goalSet = stored;
      if (begins) s.goalNotice = { goal: renderGoal(goal) };
      return { goalSet: stored };
    });
  }

  /** The chat is going: its goals' judge chats go with it. */
  retire(chatId: string): Promise<void> {
    const set = this.host.chatState.get(chatId)?.goalSet;
    return this.judges.discard(set?.goals.flatMap((g) => g.judgeChatId ?? []) ?? []);
  }

  /** After a restart: a check that was in flight lost its judge's turn, so it is told as failed. */
  resume(chatIds: string[]): void {
    for (const chatId of chatIds) {
      const goal = this.checkedGoal(chatId);
      if (goal?.judgeChatId) this.judgeSettled(goal.judgeChatId);
    }
  }

  /** The state of a chat changed. If it has stopped after new work, check its goal. */
  onState(chatId: string): void {
    const turnId = this.dueTurn(chatId);
    if (turnId !== null) void this.begin(chatId, turnId);
  }

  /**
   * The turn a check is due for, or null. A check is due once the goal's chat has stopped after a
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
    const state = host.chatState.require(chatId);
    const goal = currentGoal(state.goalSet!)!;
    this.save(chatId, (set) => ({ ...set, check: { turnId, startedAt: host.now() } }));
    try {
      const judgeChatId = await this.judges.ensure(chatId, goal);
      if (goal.judgeChatId !== judgeChatId) {
        this.save(chatId, (set) => ({
          ...set,
          goals: set.goals.map((g) => (g.id === goal.id ? { ...g, judgeChatId } : g)),
        }));
      }
      this.reads.begin(judgeChatId);
      // The send settles with the judge's whole turn; a failure of it is the check's.
      void this.judges
        .send(judgeChatId, renderAgentStatement(state.lastMessages), state.goalSet!.restricted)
        .catch((err: unknown) => this.fail(chatId, turnId, messageOf(err)));
    } catch (err) {
      this.fail(chatId, turnId, messageOf(err));
    }
    host.emitState(chatId);
  }

  /** The judge's verdict. Refused, with what was wrong, while the judge's run is still open, so it can correct itself. */
  verdict(judgeChatId: string, verdict: Verdict): VerdictReply {
    const { host } = this;
    const chatId = host.delegates.parentOf(judgeChatId);
    const set = chatId === undefined ? undefined : host.chatState.get(chatId)?.goalSet;
    const goal = chatId === undefined ? undefined : this.checkedGoal(chatId);
    if (chatId === undefined || !set?.check || goal?.judgeChatId !== judgeChatId) {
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
    const applied = applyVerdict(set, goal.id, verdict, host.now());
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
    this.act(chatId, set, ended, applied.goal, verdict, judgeChatId);
    host.emitState(chatId);
    return { ok: true, text: prompts.text('goal.verdict.ack') };
  }

  private act(
    chatId: string,
    before: StoredGoalSet,
    after: StoredGoalSet,
    goal: StoredGoalSet['goals'][number],
    verdict: Verdict,
    judgeChatId: string,
  ): void {
    const where = { index: before.current, goals: before.goals.length, goal };
    switch (verdict.outcome) {
      case 'complete': {
        const next = currentGoal(after);
        const last = after.endedAt === undefined ? null : after.endedAt - after.startedAt;
        this.log.met(chatId, where, judgeChatId, last);
        if (next === undefined) return;
        const told = prompts.render('goal.nudge.next', { goal: renderGoal(next) });
        this.log.started(
          chatId,
          { index: after.current, goals: after.goals.length, goal: next },
          told,
        );
        return this.nudge(chatId, 'started', told, next.title);
      }
      case 'not_complete': {
        const message = verdict.message!.trim();
        this.log.checked(chatId, where, 'not_complete', judgeChatId, message);
        return this.nudge(
          chatId,
          'continue',
          prompts.render('goal.nudge.not-met', {
            goal: renderGoal(goal),
            reason: message,
            'check-in': '',
          }),
          message,
        );
      }
      case 'waiting':
        return this.log.checked(chatId, where, 'waiting', judgeChatId, verdict.message!.trim());
    }
  }

  /** The judge chat came to rest. A check still open then never got its verdict. */
  judgeSettled(judgeChatId: string): void {
    const chatId = this.host.delegates.parentOf(judgeChatId);
    const set = chatId === undefined ? undefined : this.host.chatState.get(chatId)?.goalSet;
    if (
      chatId === undefined ||
      !set?.check ||
      this.checkedGoal(chatId)?.judgeChatId !== judgeChatId
    ) {
      return;
    }
    if (this.movedOn(chatId, set)) this.endCheck(chatId, judgeChatId);
    else this.fail(chatId, set.check.turnId);
  }

  /** The goal a check is running for, if one is. */
  private checkedGoal(chatId: string): StoredGoalSet['goals'][number] | undefined {
    const set = this.host.chatState.get(chatId)?.goalSet;
    return set?.check ? currentGoal(set) : undefined;
  }

  /** The chat has taken another turn, or is busy again, since the check began. */
  private movedOn(chatId: string, set: StoredGoalSet): boolean {
    const end = this.host.turnControl.lastEnd(chatId);
    return (
      !this.host.pending.atRest(chatId) || (end !== undefined && end.turnId !== set.check!.turnId)
    );
  }

  /** A check that did not happen: the chat moved on, so nothing is said. */
  private endCheck(chatId: string, judgeChatId: string): void {
    this.reads.end(judgeChatId);
    this.save(chatId, (set) => ({ ...set, check: null }));
    this.host.emitState(chatId);
  }

  /** A check that never decided is shown as failed; it is not repeated for the same stop. */
  private fail(chatId: string, turnId: string, message?: string): void {
    const { host } = this;
    const set = host.chatState.get(chatId)?.goalSet;
    const goal = set ? currentGoal(set) : undefined;
    if (!set || !goal || set.check?.turnId !== turnId) return;
    if (goal.judgeChatId !== null) this.reads.end(goal.judgeChatId);
    this.save(chatId, (s) => ({
      ...s,
      check: null,
      checkedTurnId: turnId,
      lastCheck: {
        at: host.now(),
        result: 'failed',
        ...(message !== undefined ? { message } : {}),
      },
    }));
    const verdict: GoalVerdict = 'failed';
    this.log.checked(
      chatId,
      { index: set.current, goals: set.goals.length, goal },
      verdict,
      goal.judgeChatId ?? '',
      message,
    );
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
        ...(this.host.chatState.get(chatId)?.goalSet?.restricted
          ? { restricted: true as const }
          : {}),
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

const refused = (problem: string): VerdictReply => ({
  ok: false,
  text: prompts.render('goal.verdict.refused', { problem }),
});

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
