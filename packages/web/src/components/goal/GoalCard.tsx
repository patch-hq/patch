import { useState, type Dispatch, type JSX } from 'react';
import { X } from 'lucide-react';
import type { GoalEditorAction, GoalInput } from '@patch/wire';
import { newId } from './useGoalEditor.js';

/** One goal: its number, the title, the checklist and the judge's instructions. */
export function GoalCard({
  goal,
  number,
  removable,
  dispatch,
}: {
  goal: GoalInput;
  number: number;
  removable: boolean;
  dispatch: Dispatch<GoalEditorAction>;
}): JSX.Element {
  const goalId = goal.id;
  const [judging, setJudging] = useState(goal.instructions !== '');
  return (
    <li className="gc" data-testid="goal-card">
      <span className="gc-n">{number}</span>
      <div className="gc-body">
        <textarea
          className="gc-t"
          data-testid="goal-text"
          aria-label="Goal"
          placeholder="What should this chat get done?"
          value={goal.title}
          rows={1}
          onChange={(e) => dispatch({ type: 'setTitle', goalId, title: e.target.value })}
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
            <button
              type="button"
              className="status-link"
              data-testid="goal-add-item"
              onClick={() => dispatch({ type: 'addItem', goalId, id: newId() })}
            >
              + Item
            </button>
          </li>
        </ul>
        {judging ? (
          <textarea
            className="gc-t gc-i"
            data-testid="goal-instructions"
            aria-label="Judge instructions for this goal"
            placeholder="Judge instructions for this goal"
            value={goal.instructions}
            rows={1}
            autoFocus={goal.instructions === ''}
            onChange={(e) =>
              dispatch({ type: 'setInstructions', goalId, instructions: e.target.value })
            }
          />
        ) : (
          <button
            type="button"
            className="status-link gc-add"
            data-testid="goal-add-instructions"
            onClick={() => setJudging(true)}
          >
            + Judge instructions
          </button>
        )}
      </div>
      {removable && (
        <button
          type="button"
          className="gc-x"
          data-testid="goal-remove"
          aria-label="Remove goal"
          onClick={() => dispatch({ type: 'removeGoal', goalId })}
        >
          <X size={16} aria-hidden />
        </button>
      )}
    </li>
  );
}
