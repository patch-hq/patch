// The rows of the Snooze sheet: Until done, the times, Pick a time….

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { chooseSnooze, useSnoozeChoices, type ChatRow } from '@patch/client';
import { radii, space, typography, useTheme } from '../lib/theme';

export function SnoozeList({
  row,
  onPick,
  onGoal,
  onCustom,
}: {
  /** The chat when the sheet is for one; "Until done" on it may need a goal first. */
  row: ChatRow | null;
  onPick: (until: number) => void;
  onGoal: () => void;
  onCustom: () => void;
}): React.ReactElement {
  const colors = useTheme();
  const choices = useSnoozeChoices();

  const Row = ({
    testID,
    label,
    at,
    onPress,
  }: {
    testID: string;
    label: string;
    at?: string;
    onPress: () => void;
  }): React.ReactElement => (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        minHeight: 52,
        paddingHorizontal: space.sm,
        borderRadius: radii.sm,
        backgroundColor: pressed ? colors.accentTint : 'transparent',
      })}
    >
      <Text style={{ ...typography.body, color: colors.ink }}>{label}</Text>
      {at ? <Text style={{ ...typography.secondary, color: colors.ink3 }}>{at}</Text> : null}
    </Pressable>
  );

  return (
    <View>
      {choices.map((c, i) => (
        <React.Fragment key={c.id}>
          <Row
            testID={`snooze-sheet-preset-${c.id}`}
            label={c.label}
            at={c.detail}
            onPress={() => chooseSnooze(c.id, row, { onPick, onGoal })}
          />
          {i === 0 ? (
            <View
              style={{ height: 1, backgroundColor: colors.lineSoft, marginVertical: space.xs }}
            />
          ) : null}
        </React.Fragment>
      ))}
      <Row testID="snooze-sheet-preset-custom" label="Pick a time…" onPress={onCustom} />
      <Text style={{ ...typography.secondary, color: colors.ink3, marginTop: space.md }}>
        Snoozed chats run in the background
      </Text>
    </View>
  );
}
