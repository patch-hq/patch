import { goalTitle, type GoalStrictness, type GoalView } from '@patch/wire';
import type { GoalAppeal, GoalEvalInput } from './goalEvalTypes.js';
import { prompts, type PromptStore } from './promptStore.js';

/**
 * The judge's core instructions. The sentence about read-only tools and the history file is sent
 * only when the judge has them: not at `trust` strictness, where it runs with no tools.
 */
export function judgeCore(strictness: GoalStrictness, store: PromptStore = prompts): string {
  return store.render('goal.judge.core', {
    tools: strictness === 'trust' ? '' : store.text('goal.judge.core-tools'),
  });
}

/** The agent's dispute of a ruling, for the judge to answer specifically. */
export const appealPrompt = (store: PromptStore = prompts): string =>
  store.text('goal.judge.appeal');

/** The user's extra guidance, trimmed; empty adds nothing. */
function guidanceSection(store: PromptStore): string[] {
  const g = store.text('goal.judge.guidance').trim();
  return g === '' ? [] : [store.text('goal.judge.guidance-header'), g, ''];
}

function historySection(input: GoalEvalInput, store: PromptStore): string[] {
  return input.historyFile
    ? [store.render('goal.judge.history-file', { 'history file': input.historyFile }), '']
    : [];
}

/** The goal sequence as written, each item with its id and the judge's last mark on it. */
export function renderGoals(goals: readonly GoalView[], current: number): string {
  return goals
    .map((goal, g) => {
      const head = `${g + 1}. ${goalTitle(goal)}${g === current ? '  <- the goal you are judging' : ''}${goal.outcome ? ` (${goal.outcome})` : ''}`;
      const body = goal.kind === 'prose' ? goal.text : '';
      const items =
        goal.items.length > 0
          ? goal.items.map(
              (i) => `   - [${i.mark}] ${i.text} (id ${i.id})${i.note ? ` — ${i.note}` : ''}`,
            )
          : g === current && goal.kind === 'prose'
            ? ['   (no checklist yet: list its items, by text, in your ruling)']
            : [];
      return [head, ...(body ? [`   ${body}`] : []), ...items].join('\n');
    })
    .join('\n');
}

function appealSection(appeal: GoalAppeal, store: PromptStore): string[] {
  const evidence = appeal.evidence
    .map((e, i) => `${i + 1}. [${e.kind}] ${e.where}${e.quote ? `\n   Quote: ${e.quote}` : ''}`)
    .join('\n');
  return [
    appealPrompt(store),
    '',
    store.render('goal.judge.appeal-record', {
      previous: appeal.previous,
      item: appeal.itemId,
      mark: appeal.mark,
      argument: appeal.argument,
      evidence,
    }),
    '',
  ];
}

export function buildPrompt(input: GoalEvalInput, store: PromptStore = prompts): string {
  return [
    judgeCore(input.strictness, store),
    '',
    ...guidanceSection(store),
    ...(input.appeal ? appealSection(input.appeal, store) : []),
    ...historySection(input, store),
    store.render('goal.judge.goals', { goals: renderGoals(input.goals, input.current) }),
    '',
    store.render('goal.judge.background', { background: input.background }),
    '',
    ...(input.ask ? [store.render('goal.judge.ask', { ask: input.ask }), ''] : []),
    store.render('goal.judge.statement', { statement: input.agentStatement }),
    '',
    store.text('goal.judge.scope'),
    '',
    store.text('goal.judge.record'),
    '',
    ...(input.strictness === 'full' ? [store.text('goal.judge.depth-full'), ''] : []),
    ...(input.checkIn ? [store.text('goal.judge.check-in'), ''] : []),
  ].join('\n');
}
