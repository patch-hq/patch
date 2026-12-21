// The goal editor's layout (spec/04 § Goals): one card per goal, numbered when there is more than one. Every rule lives in the wire's `goalEditorReduce`.

import type { Dispatch, JSX } from 'react';
import type { GoalEditorAction, GoalEditorState } from '@patch/wire';
import { GoalCard } from './GoalCard.js';
import { newId } from './useGoalEditor.js';

export function GoalEditor({
  state,
  dispatch,
}: {
  state: GoalEditorState;
  dispatch: Dispatch<GoalEditorAction>;
}): JSX.Element {
  const several = state.goals.length > 1;
  return (
    <div className="ge" data-testid="goal-editor">
      {state.goals.map((goal, i) => (
        <GoalCard
          key={goal.id}
          goal={goal}
          number={several ? i + 1 : null}
          removable={state.goals.length > 1}
          dispatch={dispatch}
        />
      ))}
      <button
        type="button"
        className="ge-more"
        data-testid="goal-add"
        onClick={() => dispatch({ type: 'addGoal', id: newId() })}
      >
        + Add goal
      </button>
    </div>
  );
}
