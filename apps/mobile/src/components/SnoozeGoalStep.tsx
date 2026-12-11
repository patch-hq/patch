// "Until done" on a chat with nothing to wait on: a goal is what brings it back, so
// one is drafted from the conversation to accept or edit, then set and snoozed.

import React from 'react';
import { Text } from 'react-native';
import { errorCopy, snoozeWithGoal } from '@patch/wire';
import type { ChatRow } from '../stores/types';
import { api } from '../api/rest';
import { useUiStore } from '../stores/uiStore';
import { snoozeDeps } from '../lib/snoozeApply';
import { textMin, useTheme } from '../lib/theme';
import { GoalEditorForm } from './goal/GoalEditorForm';

export function SnoozeGoalStep({
  row,
  name,
  onBack,
  onDone,
}: {
  row: ChatRow;
  name: string;
  onBack: () => void;
  onDone: () => void;
}): React.ReactElement {
  const colors = useTheme();
  const [text, setText] = React.useState<string | null>(null);

  React.useEffect(() => {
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

  if (text === null)
    return (
      <Text testID="snooze-sheet-goal-drafting" style={{ color: colors.ink3, fontSize: textMin }}>
        writing a goal…
      </Text>
    );
  return (
    <GoalEditorForm
      source={null}
      text={text}
      confirmLabel="Set goal and snooze"
      onCancel={onBack}
      onConfirm={(goals) => {
        onDone();
        void snoozeWithGoal(snoozeDeps(), row, goals, name);
      }}
    />
  );
}
