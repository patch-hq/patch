import type { JSX } from 'react';
import {
  goalEditorInput,
  goalEditorIsAdvanced,
  goalEditorProblems,
  type GoalSetInput,
  type GoalSetView,
} from '@patch/wire';
import { GoalEditor } from './GoalEditor.js';
import { useGoalEditor } from './useGoalEditor.js';

/** The editor with its own state and a Cancel / confirm footer; the modal and the snooze step both wrap it. */
export function GoalEditorForm({
  source,
  text,
  heading,
  confirmLabel,
  onConfirm,
  onCancel,
}: {
  source: GoalSetInput | GoalSetView | null;
  text?: string;
  heading?: boolean;
  confirmLabel: string;
  onConfirm: (goals: GoalSetInput) => void;
  onCancel: () => void;
}): JSX.Element {
  const [state, dispatch] = useGoalEditor(source, text);
  const problems = goalEditorProblems(state);
  return (
    <div className="ge-form">
      {heading && <h2 className="modal-title">{goalEditorIsAdvanced(state) ? 'Goals' : 'Goal'}</h2>}
      <GoalEditor state={state} dispatch={dispatch} />
      <div className="modal-actions">
        <button type="button" className="btn btn-lg" data-testid="goal-cancel" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-primary btn-lg"
          data-testid="goal-confirm"
          disabled={problems.length > 0}
          title={problems.join('\n')}
          onClick={() => onConfirm(goalEditorInput(state))}
        >
          {confirmLabel}
        </button>
      </div>
    </div>
  );
}
