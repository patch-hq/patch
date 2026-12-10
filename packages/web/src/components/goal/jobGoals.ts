import {
  goalEditorInput,
  goalEditorProblems,
  type GoalEditorState,
  type GoalSetInput,
} from '@patch/wire';

/** The inline editor is untouched while it still holds its one empty prose goal: the job then has no goals. */
export function jobGoalsUntouched(state: GoalEditorState): boolean {
  const [only] = state.goals;
  return state.goals.length === 1 && only!.kind === 'prose' && only!.text.trim() === '';
}

/** A job's goals from its inline editor: `null` when untouched, otherwise the editor's input (check `goalEditorProblems` first). */
export function jobGoalsInput(state: GoalEditorState): GoalSetInput | null {
  return jobGoalsUntouched(state) ? null : goalEditorInput(state);
}

/** What stops a job's goals being saved; empty when untouched or valid. */
export function jobGoalsProblems(state: GoalEditorState): string[] {
  return jobGoalsUntouched(state) ? [] : goalEditorProblems(state);
}
