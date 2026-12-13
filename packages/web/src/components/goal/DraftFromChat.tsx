import { useState, type JSX } from 'react';
import { errorCopy } from '@patch/wire';
import { api } from '../../api/rest.js';
import { useUiStore } from '../../stores/uiStore.js';

/** Has the host write a goal from the conversation and hands it to the editor; nothing is set until the person confirms. */
export function DraftFromChat({
  chatId,
  onDraft,
}: {
  chatId: string;
  onDraft: (goal: string) => void;
}): JSX.Element {
  const [drafting, setDrafting] = useState(false);
  function draft(): void {
    setDrafting(true);
    api
      .draftGoal(chatId)
      .then((r) => onDraft(r.goal))
      .catch((err: Error) =>
        useUiStore.getState().pushError(errorCopy.failed('draft goal'), { detail: err }),
      )
      .finally(() => setDrafting(false));
  }
  return (
    <button
      type="button"
      className="btn btn-lg"
      data-testid="goal-draft"
      disabled={drafting}
      onClick={draft}
    >
      {drafting ? 'Drafting…' : 'Draft from chat'}
    </button>
  );
}
