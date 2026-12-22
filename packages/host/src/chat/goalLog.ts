import { goalCounts, type GoalLineFields, type GoalVerdict, type GoalView } from '@patch/wire';
import type { ChatPart } from './context.js';

export type GoalLogHost = ChatPart;

type Where = { index: number; goals: number; goal: GoalView };

/** The `goal` lines: what a surface draws for a goal starting, being checked or completing. Each rides a system message, like every other line the host writes. */
export class GoalLog {
  constructor(private readonly host: GoalLogHost) {}

  /** `content` is the plain-text form an old reader shows; a reader that can parse the line never shows it. */
  private record(
    chatId: string,
    where: Where,
    fields: Partial<GoalLineFields>,
    text: string,
  ): void {
    const { index, goals, goal } = where;
    this.host.events.notice(chatId, text, {
      type: 'goal',
      kind: 'checked',
      index,
      goals,
      title: goal.title,
      ...goalCounts(goal),
      ...fields,
    });
  }

  /** A goal begins; `told` is exactly what the agent was told. */
  started(chatId: string, where: Where, told: string): void {
    this.record(chatId, where, { kind: 'started', told }, told);
  }

  /** A check found the goal not complete, or waiting, or never decided. */
  checked(
    chatId: string,
    where: Where,
    verdict: GoalVerdict,
    judgeChatId: string,
    message?: string,
    needsUser = false,
  ): void {
    this.record(
      chatId,
      where,
      {
        verdict,
        judgeChatId,
        ...(message !== undefined ? { message } : {}),
        ...(needsUser ? { needsUser } : {}),
      },
      message ?? verdict,
    );
  }

  /** A goal is complete; on the last one the set is too. */
  met(chatId: string, where: Where, judgeChatId: string, elapsedMs: number | null): void {
    this.record(
      chatId,
      where,
      {
        kind: 'met',
        judgeChatId,
        items: where.goal.items.map((i) => i.text),
        ...(elapsedMs !== null ? { last: { goals: where.goals, elapsedMs } } : {}),
      },
      where.goal.title,
    );
  }
}
