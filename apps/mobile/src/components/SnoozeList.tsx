// The rows of the Snooze sheet: the times, Pick a time….

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { chooseSnooze, useSnoozeChoices } from '@patch/client';
import { radii, space, typography, useTheme } from '../lib/theme';

export function SnoozeList({
  onPick,
  onCustom,
}: {
  onPick: (until: number) => void;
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
      {choices.map((c) => (
        <Row
          key={c.id}
          testID={`snooze-sheet-preset-${c.id}`}
          label={c.label}
          at={c.detail}
          onPress={() => chooseSnooze(c.id, onPick)}
        />
      ))}
      <Row testID="snooze-sheet-preset-custom" label="Pick a time…" onPress={onCustom} />
      <Text style={{ ...typography.secondary, color: colors.ink3, marginTop: space.md }}>
        Snoozed chats run in the background
      </Text>
    </View>
  );
}
