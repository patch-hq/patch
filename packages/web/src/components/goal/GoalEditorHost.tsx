// The goal editor as a modal over whatever is open. Every entry point (header
// menu, goal row, sidebar menu, `/goal`) opens it through `uiStore.openGoalEditor`.

import type { JSX } from 'react';
import { goalSetOpen } from '@patch/wire';
import { useChatStore } from '@patch/client';
import { useUiStore } from '../../stores/uiStore.js';
import { Modal } from '../Modal.js';
import { GoalEditorForm } from './GoalEditorForm.js';
import { setGoal } from './setGoal.js';

export function GoalEditorHost(): JSX.Element | null {
  const target = useUiStore((s) => s.goalEditor);
  const close = useUiStore((s) => s.closeGoalEditor);
  const goalSet = useChatStore((s) => (target ? (s.chats[target.chatId]?.goalSet ?? null) : null));

  if (!target) return null;
  const editing = goalSetOpen(goalSet);
  return (
    <Modal
      testId="goal-edit-modal"
      label={editing ? 'Edit goal' : 'Set goal'}
      className="modal-card goal-edit-modal"
      onClose={close}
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
    </Modal>
  );
}
