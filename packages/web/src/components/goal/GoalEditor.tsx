// The goal editor's layout (spec/04 § Goals): numbered goal cards when there is
// more than one goal or any checklist, a single card otherwise, then the options
// of the whole set. Every rule lives in the wire's `goalEditorReduce`.

import type { Dispatch, JSX } from 'react';
import { goalEditorIsAdvanced, type GoalEditorAction, type GoalEditorState } from '@patch/wire';
import { GoalCard } from './GoalCard.js';
import { GoalOptions } from './GoalOptions.js';
import { newId } from './useGoalEditor.js';

export function GoalEditor({
  state,
  dispatch,
}: {
  state: GoalEditorState;
  dispatch: Dispatch<GoalEditorAction>;
}): JSX.Element {
  const advanced = goalEditorIsAdvanced(state);
  return (
    <div className="ge" data-testid="goal-editor" data-layout={advanced ? 'advanced' : 'simple'}>
      {state.goals.map((goal, i) => (
        <GoalCard
          key={goal.id}
          goal={goal}
          number={advanced ? i + 1 : null}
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
      <GoalOptions state={state} dispatch={dispatch} />
    </div>
  );
}
