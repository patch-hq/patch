import type { GoalAppeal } from '../goalEvalTypes.js';
import type { ChatPart } from './context.js';
import { currentGoal, goalOpen } from './goalSet.js';

export type GoalAppealsHost = ChatPart<'goals' | 'goalJudge' | 'contextCapture', 'evaluateGoal'>;

export interface AppealResult {
  accepted: boolean;
  reason: string;
}

/**
 * The agent disputes the mark on one item of its current goal. The judge checks the evidence and
 * rules on that item alone; when it gives the mark the agent argued for, the mark is applied exactly
 * as a ruling at a stop would be. Appeals may repeat.
 */
export class GoalAppeals {
  constructor(private readonly host: GoalAppealsHost) {}

  async appeal(chatId: string, appeal: Omit<GoalAppeal, 'previous'>): Promise<AppealResult> {
    const { host } = this;
    const evaluate = host.opts.evaluateGoal;
    if (!evaluate) throw new Error('No goal judge is configured, so nothing was checked.');
    const set = host.chatState.require(chatId).goalSet;
    const goal = set && goalOpen(set) ? currentGoal(set) : undefined;
    if (!set || !goal) throw new Error('This chat has no open goal.');
    const item = goal.items.find((i) => i.id === appeal.itemId);
    if (!item) throw new Error(`The current goal has no item ${appeal.itemId}.`);
    const previous = `item "${item.text}" is ${item.mark}${item.note ? `: ${item.note}` : ''}`;
    const ruling = await evaluate(
      host.goalJudge.build(chatId, set, { appeal: { ...appeal, previous } }),
      host.contextCapture.judgeSink(chatId),
    );
    if (ruling === null)
      throw new Error('The goal judge gave no answer, so the mark stands. Try the appeal again.');
    const given = ruling.items.find((i) => i.id === appeal.itemId);
    if (given?.mark !== appeal.mark) {
      return { accepted: false, reason: `Appeal rejected: ${ruling.reason}` };
    }
    host.goals.land(chatId, { ...ruling, items: [given], needsYou: [] }, false);
    return { accepted: true, reason: ruling.reason };
  }
}
