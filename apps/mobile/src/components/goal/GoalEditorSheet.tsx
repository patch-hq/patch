// The goal editor as a bottom sheet over whatever is open. Every entry point (the
// goal row, the long-press sheet, `/goal`) opens it through `showGoalEditor`.

import React from 'react';
import { createAccountStore } from '@patch/client';
import { goalSetOpen } from '@patch/wire';
import { useChatStore } from '@patch/client';
import { writeGoal } from '../../lib/chatMeta';
import { Sheet } from '../ui/Sheet';
import { GoalEditorForm } from './GoalEditorForm';

export interface GoalEditorTarget {
  chatId: string;
  /** Opens on this text as a new goal instead of the chat's own. */
  text?: string;
  /** Runs once the host has accepted the goals; its presence makes the button "Confirm". */
  onConfirmed?: () => void;
}

interface EditorState {
  target: GoalEditorTarget | null;
  open(target: GoalEditorTarget): void;
  close(): void;
}

const useGoalEditorStore = createAccountStore<EditorState>((set) => ({
  target: null,
  open: (target) => set({ target }),
  close: () => set({ target: null }),
}));

export function showGoalEditor(target: GoalEditorTarget): void {
  useGoalEditorStore.getState().open(target);
}

export function GoalEditorSheet(): React.ReactElement | null {
  const target = useGoalEditorStore((s) => s.target);
  return target === null ? null : <SheetBody target={target} />;
}

function SheetBody({ target }: { target: GoalEditorTarget }): React.ReactElement {
  const close = useGoalEditorStore((s) => s.close);
  const goalSet = useChatStore((s) => s.chats[target.chatId]?.goalSet ?? null);
  const editing = goalSetOpen(goalSet);
  return (
    <Sheet testID="goal-editor-sheet" onClose={close}>
      <GoalEditorForm
        source={target.text !== undefined ? null : goalSet}
        {...(target.text !== undefined ? { text: target.text } : {})}
        heading
        confirmLabel={target.onConfirmed ? 'Confirm' : editing ? 'Save' : 'Set goal'}
        onCancel={close}
        onConfirm={(goals) => {
          close();
          void writeGoal(target.chatId, goals).then((ok) => ok && target.onConfirmed?.());
        }}
      />
    </Sheet>
  );
}
