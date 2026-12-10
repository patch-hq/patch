// The goal editor as a bottom sheet over whatever is open. Every entry point (the
// goal row, the long-press sheet, `/goal`) opens it through `showGoalEditor`. It
// pads past the system navigation bar once (`insets.bottom`) — portfolio CLAUDE.md
// § Android nav bar.

import React from 'react';
import { Modal, Pressable, ScrollView } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { create } from 'zustand';
import { goalSetOpen } from '@patch/wire';
import { useChatStore } from '../../stores/chatStore';
import { writeGoal } from '../../lib/chatMeta';
import { radii, space, useTheme } from '../../lib/theme';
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

const useGoalEditorStore = create<EditorState>((set) => ({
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
  const colors = useTheme();
  const insets = useSafeAreaInsets();
  const close = useGoalEditorStore((s) => s.close);
  const goalSet = useChatStore((s) => s.chats[target.chatId]?.goalSet ?? null);
  const editing = goalSetOpen(goalSet);
  return (
    <Modal visible transparent animationType="slide" onRequestClose={close}>
      <Pressable
        testID="goal-editor-backdrop"
        style={{ flex: 1, backgroundColor: colors.shade }}
        onPress={close}
      >
        <Pressable
          testID="goal-editor-sheet"
          onPress={() => {}}
          style={{
            marginTop: 'auto',
            maxHeight: '90%',
            backgroundColor: colors.bgElevated,
            borderTopLeftRadius: radii.lg,
            borderTopRightRadius: radii.lg,
            paddingHorizontal: space.lg,
            paddingTop: space.lg,
            paddingBottom: space.md + insets.bottom,
          }}
        >
          <ScrollView keyboardShouldPersistTaps="handled">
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
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
