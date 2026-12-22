// The goal editor's layout (spec/04 § Goals): a numbered row per goal. Every rule lives in the wire's `goalEditorReduce`.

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
  return (
    <div className="ge" data-testid="goal-editor">
      <ol className="gc-list">
        {state.goals.map((goal, i) => (
          <GoalCard
            key={goal.id}
            goal={goal}
            number={i + 1}
            removable={state.goals.length > 1}
            dispatch={dispatch}
          />
        ))}
      </ol>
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
