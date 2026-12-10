// "Until done" on a chat with nothing to wait on: a goal is what brings it back, so
// one is drafted from the conversation to accept or edit, then set and snoozed.

import React from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { errorCopy, snoozeWithGoal } from '@patch/wire';
import type { ChatRow } from '../stores/types';
import { api } from '../api/rest';
import { useUiStore } from '../stores/uiStore';
import { snoozeDeps } from '../lib/snoozeApply';
import { radii, space, typography, useTheme } from '../lib/theme';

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

  const goal = (text ?? '').trim();
  const submit = (): void => {
    onDone();
    void snoozeWithGoal(snoozeDeps(), row, goal, name);
  };

  return (
    <View style={{ gap: space.md }}>
      <TextInput
        testID="snooze-sheet-goal"
        accessibilityLabel="Goal"
        placeholder="writing a goal…"
        placeholderTextColor={colors.ink3}
        editable={text !== null}
        value={text ?? ''}
        onChangeText={setText}
        multiline
        style={{
          ...typography.body,
          color: colors.ink,
          minHeight: 110,
          textAlignVertical: 'top',
          paddingVertical: space.sm,
          paddingHorizontal: space.md,
          borderRadius: radii.sm,
          borderWidth: 1,
          borderColor: colors.divider,
        }}
      />
      <View style={{ alignItems: 'flex-end' }}>
        <Pressable
          testID="snooze-sheet-goal-submit"
          accessibilityRole="button"
          accessibilityState={{ disabled: goal === '' }}
          disabled={goal === ''}
          onPress={submit}
          style={{
            paddingHorizontal: space.lg,
            paddingVertical: space.md,
            borderRadius: radii.md,
            backgroundColor: colors.ink,
            opacity: goal === '' ? 0.4 : 1,
          }}
        >
          <Text style={{ ...typography.label, color: colors.paperRaised }}>Snooze</Text>
        </Pressable>
      </View>
    </View>
  );
}
