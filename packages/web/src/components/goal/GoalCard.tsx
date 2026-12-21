import type { Dispatch, JSX } from 'react';
import { X } from 'lucide-react';
import type { GoalEditorAction, GoalInput } from '@patch/wire';
import { newId } from './useGoalEditor.js';

/** One goal: its number (when there are several), the title, the judge's instructions, and the checklist. */
export function GoalCard({
  goal,
  number,
  removable,
  dispatch,
}: {
  goal: GoalInput;
  number: number | null;
  removable: boolean;
  dispatch: Dispatch<GoalEditorAction>;
}): JSX.Element {
  const goalId = goal.id;
  return (
    <div className="gc" data-testid="goal-card">
      <div className="gc-top">
        {number !== null && <span className="gc-n">{number}</span>}
        <span className="sp" />
        {removable && (
          <button
            type="button"
            className="gc-x"
            data-testid="goal-remove"
            aria-label="Remove goal"
            onClick={() => dispatch({ type: 'removeGoal', goalId })}
          >
            <X size={14} aria-hidden />
          </button>
        )}
      </div>
      <textarea
        className="gc-t"
        data-testid="goal-text"
        aria-label="Goal"
        placeholder="What should this chat get done?"
        value={goal.title}
        rows={1}
        onChange={(e) => dispatch({ type: 'setTitle', goalId, title: e.target.value })}
      />
      <textarea
        className="gc-t"
        data-testid="goal-instructions"
        aria-label="Instructions for the judge"
        placeholder="Instructions for the judge"
        value={goal.instructions}
        rows={1}
        onChange={(e) =>
          dispatch({ type: 'setInstructions', goalId, instructions: e.target.value })
        }
      />
      <ul className="gc-cl">
        {goal.items.map((item) => (
          <li key={item.id}>
            <span className="bx" aria-hidden />
            <input
              data-testid="goal-item"
              aria-label="Item"
              value={item.text}
              autoFocus={item.text === ''}
              onChange={(e) =>
                dispatch({ type: 'setItem', goalId, itemId: item.id, text: e.target.value })
              }
            />
            <button
              type="button"
              className="gc-x"
              aria-label="Remove item"
              onClick={() => dispatch({ type: 'removeItem', goalId, itemId: item.id })}
            >
              <X size={14} aria-hidden />
            </button>
          </li>
        ))}
        <li className="new">
          <span className="bx" aria-hidden />
          <button
            type="button"
            className="status-link"
            data-testid="goal-add-item"
            onClick={() => dispatch({ type: 'addItem', goalId, id: newId() })}
          >
            Add item
          </button>
        </li>
      </ul>
    </div>
  );
}
