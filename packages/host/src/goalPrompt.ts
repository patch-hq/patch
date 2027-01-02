import type { GoalView } from '@patch/wire';
import { prompts, type PromptStore } from './promptStore.js';

/** The steps being judged: each with the lines under it, their ids, what is marked and the judge's last note. */
export function renderJudgedSteps(steps: readonly GoalView[]): string {
  return steps
    .flatMap((step) => [
      `${step.title}${steps.length > 1 ? ` (id ${step.id})` : ''}  <- the goal you are judging`,
      ...step.items.map(
        (i) =>
          `${'  '.repeat(i.depth ?? 1)} - [${i.mark}] ${i.text} (id ${i.id})${i.note ? ` — ${i.note}` : ''}`,
      ),
    ])
    .join('\n');
}

/**
 * What a judge chat is told each turn, from the goal as it stands: the instructions, the user's
 * guidance, and only the steps under review. Built per turn so an edit applies to the next review.
 */
export function judgeSystemPrompt(
  steps: readonly GoalView[],
  store: PromptStore = prompts,
): string {
  const guidance = store.text('goal.judge.guidance').trim();
  return [
    store.render('goal.judge.core', { tools: '' }),
    ...(guidance === '' ? [] : [store.text('goal.judge.guidance-header'), guidance]),
    store.render('goal.judge.goals', { goals: renderJudgedSteps(steps) }),
    store.text('goal.judge.scope'),
    store.text('goal.judge.record'),
  ].join('\n\n');
}
