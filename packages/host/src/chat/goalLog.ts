import { goalCounts, goalTitle, type GoalEventFields, type GoalView } from '@patch/wire';
import { clip } from '../goalRender.js';
import type { ChatPart } from './context.js';
import type { Ruled } from './goalRuling.js';

export type GoalLogHost = ChatPart;

/** The persisted `chat.goal_event` rows: what a surface draws for a goal starting, being checked, met or ruled impossible. */
export class GoalLog {
  constructor(private readonly host: GoalLogHost) {}

  private record(chatId: string, fields: GoalEventFields): void {
    this.host.events.emit({
      type: 'chat.goal_event',
      chatId,
      seq: this.host.events.nextSeq(chatId),
      createdAt: this.host.now(),
      ...fields,
    });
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
