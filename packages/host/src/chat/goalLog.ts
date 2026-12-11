import { goalCounts, goalTitle, type GoalLineFields, type GoalView } from '@patch/wire';
import { clip } from '../goalRender.js';
import type { ChatPart } from './context.js';
import type { Ruled } from './goalRuling.js';

export type GoalLogHost = ChatPart;

/** The `goal` lines: what a surface draws for a goal starting, being checked, met or ruled impossible. Each rides a system message, like every other line the host writes. */
export class GoalLog {
  constructor(private readonly host: GoalLogHost) {}

  /** `content` is the plain-text form an old reader shows; a reader that can parse the line never shows it. */
  private record(chatId: string, fields: Omit<GoalLineFields, 'type'>): void {
    const content =
      fields.told ??
      fields.reason ??
      fields.ask?.question ??
      (fields.total > 0 ? `${fields.done} of ${fields.total} done` : fields.title);
    this.host.events.notice(chatId, content, { type: 'goal', ...fields });
  }

  /** A goal begins; `told` is exactly what the agent was told. */
  started(chatId: string, index: number, goal: GoalView, told: string): void {
    this.record(chatId, {
      kind: 'started',
      index,
      title: goalTitle(goal),
      ...goalCounts(goal),
      told,
    });
  }

  /** The judge ruled. `answer` is the agent's reply to the question the ruling answers, when there was one. */
  ruled(chatId: string, ruled: Ruled, answer: string): void {
    const { goal, index, outcome, answered } = ruled;
    this.record(chatId, {
      kind:
        outcome.kind === 'met' ? 'met' : outcome.kind === 'impossible' ? 'impossible' : 'checked',
      index,
      title: goalTitle(goal),
      ...goalCounts(goal),
      ...(answered !== null ? { ask: { question: answered, answer: clip(answer, 2000) } } : {}),
      ...(outcome.kind === 'impossible' ? { reason: outcome.reason } : {}),
    });
  }
}
