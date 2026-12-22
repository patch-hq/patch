import { GoalSetInput, type GoalInput, type GoalSetView } from './goals.js';

// The goal editor's state and reducer, shared by web and mobile so neither
// re-implements it. Ids are supplied by the caller (a uuid on a surface), which
// keeps every transition pure.

export interface GoalEditorState {
  goals: GoalInput[];
}

export type GoalEditorAction =
  | { type: 'addGoal'; id: string }
  | { type: 'removeGoal'; goalId: string }
  | { type: 'moveGoal'; goalId: string; by: -1 | 1 }
  | { type: 'setTitle'; goalId: string; title: string }
  | { type: 'setInstructions'; goalId: string; instructions: string }
  | { type: 'addItem'; goalId: string; id: string }
  | { type: 'setItem'; goalId: string; itemId: string; text: string }
  | { type: 'removeItem'; goalId: string; itemId: string };

const blank = (id: string, title = ''): GoalInput => ({ id, title, instructions: '', items: [] });

/** A new set of one empty goal, or the editor on an existing set (input or view) with its ids kept. */
export function goalEditorFrom(
  source: GoalSetInput | GoalSetView | null,
  defaults: { id: string; title?: string },
): GoalEditorState {
  if (!source) return { goals: [blank(defaults.id, defaults.title)] };
  return {
    goals: source.goals.map((g) => ({
      id: g.id,
      title: g.title,
      instructions: g.instructions,
      items: g.items.map(({ id, text }) => ({ id, text })),
    })),
  };
}

function editGoal(
  state: GoalEditorState,
  goalId: string,
  edit: (goal: GoalInput) => GoalInput,
): GoalEditorState {
  return { goals: state.goals.map((g) => (g.id === goalId ? edit(g) : g)) };
}

export function goalEditorReduce(
  state: GoalEditorState,
  action: GoalEditorAction,
): GoalEditorState {
  switch (action.type) {
    case 'addGoal':
      return { goals: [...state.goals, blank(action.id)] };
    case 'removeGoal':
      return state.goals.length < 2
        ? state
        : { goals: state.goals.filter((g) => g.id !== action.goalId) };
    case 'moveGoal': {
      const from = state.goals.findIndex((g) => g.id === action.goalId);
      const to = from + action.by;
      if (from < 0 || to < 0 || to >= state.goals.length) return state;
      const goals = [...state.goals];
      [goals[from], goals[to]] = [goals[to]!, goals[from]!];
      return { goals };
    }
    case 'setTitle':
      return editGoal(state, action.goalId, (g) => ({ ...g, title: action.title }));
    case 'setInstructions':
      return editGoal(state, action.goalId, (g) => ({ ...g, instructions: action.instructions }));
    case 'addItem':
      return editGoal(state, action.goalId, (g) => ({
        ...g,
        items: [...g.items, { id: action.id, text: '' }],
      }));
    case 'setItem':
      return editGoal(state, action.goalId, (g) => ({
        ...g,
        items: g.items.map((i) => (i.id === action.itemId ? { ...i, text: action.text } : i)),
      }));
    case 'removeItem':
      return editGoal(state, action.goalId, (g) => ({
        ...g,
        items: g.items.filter((i) => i.id !== action.itemId),
      }));
  }
}

/** Whether the editor is still the one empty goal it opens with: nothing has been asked for yet. */
export function goalEditorIsBlank(state: GoalEditorState): boolean {
  const [only] = state.goals;
  return state.goals.length === 1 && only!.title.trim() === '' && only!.items.length === 0;
}

/** What stops the set being saved, one line each; empty when it can be. */
export function goalEditorProblems(state: GoalEditorState): string[] {
  return state.goals.flatMap((g, n) => (g.title.trim() ? [] : [`Goal ${n + 1} has no title`]));
}

/** The request body for a valid editor: text trimmed and blank items dropped. */
export function goalEditorInput(state: GoalEditorState): GoalSetInput {
  return GoalSetInput.parse({
    goals: state.goals.map((g) => ({
      ...g,
      title: g.title.trim(),
      instructions: g.instructions.trim(),
      items: g.items.filter((i) => i.text.trim()).map((i) => ({ ...i, text: i.text.trim() })),
    })),
  });
}
