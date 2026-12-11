import type { Dispatch, JSX } from 'react';
import { X } from 'lucide-react';
import type { GoalEditorAction, GoalInput, GoalKind } from '@patch/wire';
import { newId } from './useGoalEditor.js';

const KINDS: { kind: GoalKind; label: string }[] = [
  { kind: 'prose', label: 'Prose' },
  { kind: 'checklist', label: 'Checklist' },
];

/** One goal: its number (when there are several), the Prose/Checklist toggle, the text, and a checklist's items. */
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
    <div className="gc" data-testid="goal-card" data-kind={goal.kind}>
      <div className="gc-top">
        {number !== null && <span className="gc-n">{number}</span>}
        <span className="sp" />
        <span className="gc-tg" role="radiogroup" aria-label="Goal kind">
          {KINDS.map(({ kind, label }) => (
            <button
              key={kind}
              type="button"
              role="radio"
              aria-checked={goal.kind === kind}
              className={goal.kind === kind ? 'on' : ''}
              data-testid={`goal-kind-${kind}`}
              onClick={() => dispatch({ type: 'setKind', goalId, kind })}
            >
              {label}
            </button>
          ))}
        </span>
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
        aria-label={goal.kind === 'checklist' ? 'Goal title' : 'Goal'}
        placeholder={goal.kind === 'checklist' ? 'Goal' : 'What should this chat get done?'}
        value={goal.text}
        rows={1}
        onChange={(e) => dispatch({ type: 'setText', goalId, text: e.target.value })}
      />
      {goal.kind === 'checklist' && (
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
      )}
    </div>
  );
}
