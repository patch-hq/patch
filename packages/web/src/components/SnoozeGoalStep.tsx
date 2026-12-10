// "Until done" on a chat with nothing to wait on: a goal is what brings it back,
// so one is drafted from the conversation to accept or edit, then set and snoozed.

import { useEffect, useState, type JSX } from 'react';
import { Clock } from 'lucide-react';
import { errorCopy, snoozeWithGoal } from '@patch/wire';
import { api } from '../api/rest.js';
import { useUiStore } from '../stores/uiStore.js';
import { chatName, snoozeDeps } from '../lib/snoozeApply.js';
import type { ChatRow } from '../stores/types.js';
import { useNavigate } from 'react-router-dom';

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

  function submit(): void {
    onDone();
    void snoozeWithGoal(snoozeDeps(navigate), row, text!.trim(), chatName(row));
  }

  return (
    <div className="snooze-step">
      <textarea
        className="snooze-goal"
        data-testid="snooze-sheet-goal"
        aria-label="Goal"
        placeholder={text === null ? 'writing a goal…' : ''}
        disabled={text === null}
        value={text ?? ''}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="snooze-foot">
        <button
          type="button"
          className="snooze-primary"
          data-testid="snooze-sheet-goal-submit"
          disabled={text === null || text.trim() === ''}
          onClick={submit}
        >
          <Clock size={15} aria-hidden />
          Snooze
        </button>
      </div>
    </div>
  );
}
