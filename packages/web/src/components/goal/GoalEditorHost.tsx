// The goal editor as a modal over whatever is open. Every entry point (header
// menu, goal row, sidebar menu, `/goal`) opens it through `uiStore.openGoalEditor`.

import { useEffect, type JSX } from 'react';
import { goalSetOpen } from '@patch/wire';
import { useChatStore } from '../../stores/chatStore.js';
import { useUiStore } from '../../stores/uiStore.js';
import { ModalOverlay } from '../ModalOverlay.js';
import { GoalEditorForm } from './GoalEditorForm.js';
import { setGoal } from './setGoal.js';

export function GoalEditorHost(): JSX.Element | null {
  const target = useUiStore((s) => s.goalEditor);
  const close = useUiStore((s) => s.closeGoalEditor);
  const goalSet = useChatStore((s) => (target ? (s.chats[target.chatId]?.goalSet ?? null) : null));

  useEffect(() => {
    if (!target) return;
    function onKey(e: KeyboardEvent): void {
      if (e.key === 'Escape') close();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [target, close]);

  if (!target) return null;
  const editing = goalSetOpen(goalSet);
  return (
    <ModalOverlay testId="goal-edit-overlay">
      <div className="modal-backdrop" onClick={close} />
      <div
        className="modal-card goal-edit-modal"
        data-testid="goal-edit-modal"
        role="dialog"
        aria-modal="true"
        aria-label={editing ? 'Edit goal' : 'Set goal'}
      >
        <GoalEditorForm
          source={target.text !== undefined ? null : goalSet}
          {...(target.text !== undefined ? { text: target.text } : {})}
          heading
          draftChatId={target.chatId}
          confirmLabel={target.onConfirmed ? 'Confirm' : editing ? 'Save' : 'Set goal'}
          onCancel={close}
          onConfirm={(goals) => {
            close();
            void setGoal(target.chatId, goals).then((ok) => ok && target.onConfirmed?.());
          }}
        />
      </div>
    </ModalOverlay>
  );
}
