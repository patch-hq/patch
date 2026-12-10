// "Until done" on a chat with nothing to wait on: a goal is what brings it back,
// so one is drafted from the conversation to accept or edit, then set and snoozed.

import { useEffect, useState, type JSX } from 'react';
import { useNavigate } from 'react-router-dom';
import { errorCopy, snoozeWithGoal } from '@patch/wire';
import { api } from '../api/rest.js';
import { useUiStore } from '../stores/uiStore.js';
import { chatName, snoozeDeps } from '../lib/snoozeApply.js';
import type { ChatRow } from '../stores/types.js';
import { GoalEditorForm } from './goal/GoalEditorForm.js';

export function SnoozeGoalStep({
  row,
  onBack,
  onDone,
}: {
  row: ChatRow;
  onBack: () => void;
  onDone: () => void;
}): JSX.Element {
  const navigate = useNavigate();
  const [text, setText] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api
      .draftGoal(row.chatId)
      .then((r) => live && setText(r.goal))
      .catch((err: Error) => {
        if (!live) return;
        useUiStore.getState().pushError(errorCopy.failed('draft goal'), { detail: err.message });
        onBack();
      });
    return () => {
      live = false;
    };
  }, [row.chatId, onBack]);

  return (
    <div className="snooze-step">
      {text === null ? (
        <p data-testid="snooze-goal-drafting">Writing a goal…</p>
      ) : (
        <GoalEditorForm
          source={null}
          text={text}
          confirmLabel="Set goal and snooze"
          onCancel={onBack}
          onConfirm={(goals) => {
            onDone();
            void snoozeWithGoal(snoozeDeps(navigate), row, goals, chatName(row));
          }}
        />
      )}
    </div>
  );
}
