import type { GoalView } from '@patch/wire';
import { prompts, type PromptStore } from './promptStore.js';

/** The goal being judged: its title, then each item with its id, its mark and the judge's last note. */
export function renderJudgedGoal(goal: GoalView): string {
  const items = goal.items.map(
    (i) => `   - [${i.mark}] ${i.text} (id ${i.id})${i.note ? ` — ${i.note}` : ''}`,
  );
  return [`${goal.title}  <- the goal you are judging`, ...items].join('\n');
}

/**
 * What a judge chat is told each turn, from the goal as it stands: the instructions, the user's
 * guidance followed by this goal's own, only this goal, and the chat it reads. Built per turn so
 * an edit applies to the next check.
 */
export function judgeSystemPrompt(
  goal: GoalView,
  chatId: string,
  store: PromptStore = prompts,
): string {
  const guidance = [store.text('goal.judge.guidance').trim(), goal.instructions.trim()]
    .filter((g) => g !== '')
    .join('\n\n');
  return [
    store.render('goal.judge.core', { tools: '' }),
    ...(guidance === '' ? [] : [store.text('goal.judge.guidance-header'), guidance]),
    store.render('goal.judge.goals', { goals: renderJudgedGoal(goal) }),
    store.render('goal.judge.chat', { chatId }),
    store.text('goal.judge.scope'),
    store.text('goal.judge.record'),
  ].join('\n\n');
}
