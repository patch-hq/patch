import {
  GoalSetInput,
  type GoalInput,
  type GoalKind,
  type GoalSetView,
  type GoalStrictness,
  type ReminderEvery,
} from './goals.js';

// The goal editor's state and reducer, shared by web and mobile so neither
// re-implements it. Ids are supplied by the caller (a uuid on a surface), which
// keeps every transition pure.

export interface GoalEditorState {
  goals: GoalInput[];
  strictness: GoalStrictness;
  checkInEvery: ReminderEvery | null;
  remindEvery: ReminderEvery | null;
}

export type GoalEditorAction =
  | { type: 'addGoal'; id: string }
  | { type: 'removeGoal'; goalId: string }
  | { type: 'moveGoal'; goalId: string; by: -1 | 1 }
  | { type: 'setKind'; goalId: string; kind: GoalKind }
  | { type: 'setText'; goalId: string; text: string }
  | { type: 'addItem'; goalId: string; id: string }
  | { type: 'setItem'; goalId: string; itemId: string; text: string }
  | { type: 'removeItem'; goalId: string; itemId: string }
  | { type: 'setStrictness'; strictness: GoalStrictness }
  | { type: 'setCheckIn'; every: ReminderEvery | null }
  | { type: 'setRemind'; every: ReminderEvery | null };

const prose = (id: string, text = ''): GoalInput => ({ id, kind: 'prose', text, items: [] });

/** A new set of one prose goal, or the editor on an existing set (input or view) with its ids kept. */
export function goalEditorFrom(
  source: GoalSetInput | GoalSetView | null,
  defaults: { id: string; strictness: GoalStrictness; text?: string },
): GoalEditorState {
  if (!source) {
    return {
      goals: [prose(defaults.id, defaults.text)],
      strictness: defaults.strictness,
      checkInEvery: null,
      remindEvery: null,
    };
  }
  return {
    goals: source.goals.map((g) => ({
      id: g.id,
      kind: g.kind,
      text: g.text,
      items: g.kind === 'checklist' ? g.items.map(({ id, text }) => ({ id, text })) : [],
    })),
    strictness: source.strictness,
    checkInEvery: source.checkInEvery,
    remindEvery: source.remindEvery,
  };
}

function editGoal(
  state: GoalEditorState,
  goalId: string,
  edit: (goal: GoalInput) => GoalInput,
): GoalEditorState {
  return { ...state, goals: state.goals.map((g) => (g.id === goalId ? edit(g) : g)) };
}

export function goalEditorReduce(
  state: GoalEditorState,
  action: GoalEditorAction,
): GoalEditorState {
  switch (action.type) {
    case 'addGoal':
      return { ...state, goals: [...state.goals, prose(action.id)] };
    case 'removeGoal':
      return state.goals.length < 2
        ? state
        : { ...state, goals: state.goals.filter((g) => g.id !== action.goalId) };
    case 'moveGoal': {
      const from = state.goals.findIndex((g) => g.id === action.goalId);
      const to = from + action.by;
      if (from < 0 || to < 0 || to >= state.goals.length) return state;
      const goals = [...state.goals];
      [goals[from], goals[to]] = [goals[to]!, goals[from]!];
      return { ...state, goals };
    }
    case 'setKind':
      return editGoal(state, action.goalId, (g) =>
        g.kind === action.kind ? g : { ...g, kind: action.kind, items: [] },
      );
    case 'setText':
      return editGoal(state, action.goalId, (g) => ({ ...g, text: action.text }));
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
    case 'setStrictness':
      return { ...state, strictness: action.strictness };
    case 'setCheckIn':
      return { ...state, checkInEvery: action.every };
    case 'setRemind':
      return { ...state, remindEvery: action.every };
  }
}

/** The cadence picked when a unit is first chosen. */
const DEFAULT_CADENCE_N = 5;

/** A cadence after its unit is picked: `off` clears it, a unit keeps the count already set (else 5). */
export function goalCadenceWithUnit(
  current: ReminderEvery | null,
  unit: ReminderEvery['unit'] | 'off',
): ReminderEvery | null {
  return unit === 'off' ? null : { unit, n: current?.n ?? DEFAULT_CADENCE_N };
}

/** Whether the editor is still the one empty prose goal it opens with: nothing has been asked for yet. */
export function goalEditorIsBlank(state: GoalEditorState): boolean {
  const [only] = state.goals;
  return state.goals.length === 1 && only!.kind === 'prose' && only!.text.trim() === '';
}

/** Whether the editor needs its advanced layout: more than one goal, or any checklist. */
export function goalEditorIsAdvanced(state: GoalEditorState): boolean {
  return state.goals.length > 1 || state.goals.some((g) => g.kind === 'checklist');
}

/** What stops the set being saved, one line each; empty when it can be. */
export function goalEditorProblems(state: GoalEditorState): string[] {
  const problems: string[] = [];
  for (const [n, g] of state.goals.entries()) {
    const label = `Goal ${n + 1}`;
    if (!g.text.trim()) problems.push(`${label} has no text`);
    if (g.kind === 'checklist' && !g.items.some((i) => i.text.trim()))
      problems.push(`${label} has no items`);
  }
  return problems;
}

/** The request body for a valid editor: text trimmed and blank items dropped. */
export function goalEditorInput(state: GoalEditorState): GoalSetInput {
  return GoalSetInput.parse({
    ...state,
    goals: state.goals.map((g) => ({
      ...g,
      text: g.text.trim(),
      items: g.items.filter((i) => i.text.trim()).map((i) => ({ ...i, text: i.text.trim() })),
    })),
  });
}
