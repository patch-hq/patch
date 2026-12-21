// "Pick a time…": a typed `YYYY-MM-DD HH:mm` and the one button that acts on it
// (snooze, or schedule a send).

import React from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { AlarmClock } from 'lucide-react-native';
import { errorCopy, formatWakeAt } from '@patch/wire';
import { parseCustomSnooze, SnoozeTimeError } from '@patch/client';
import { useUiStore } from '../stores/uiStore';
import { radii, space, textMin, typography, useTheme } from '../lib/theme';

export function SnoozeCustomStep({
  onPick,
  verb = 'Snooze',
}: {
  onPick: (at: number) => void;
  verb?: string;
}): React.ReactElement {
  const colors = useTheme();
  const [value, setValue] = React.useState('');
  let at: number | null = null;
  try {
    at = parseCustomSnooze(value);
  } catch {
    at = null;
  }

  const submit = (): void => {
    let until: number;
    try {
      until = parseCustomSnooze(value);
    } catch (e) {
      const key = e instanceof SnoozeTimeError ? e.key : 'chooseTime';
      useUiStore.getState().pushError(errorCopy.title(key), { detail: e as Error });
      return;
    }
    onPick(until);
  };

  return (
    <View style={{ gap: space.md }}>
      <TextInput
        testID="snooze-sheet-custom-input"
        accessibilityLabel={`${verb} until`}
        placeholder="YYYY-MM-DD HH:mm"
        placeholderTextColor={colors.ink3}
        value={value}
        onChangeText={setValue}
        onSubmitEditing={submit}
        autoFocus
        returnKeyType="done"
        style={{
          ...typography.body,
          color: colors.ink,
          paddingVertical: space.sm,
          paddingHorizontal: space.md,
          borderRadius: radii.sm,
          borderWidth: 1,
          borderColor: colors.divider,
        }}
      />
      <View style={{ alignItems: 'flex-end' }}>
        <Pressable
          testID="snooze-sheet-custom-submit"
          accessibilityRole="button"
          accessibilityState={{ disabled: value.trim() === '' }}
          disabled={value.trim() === ''}
          onPress={submit}
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: space.sm,
            paddingHorizontal: space.lg,
            paddingVertical: space.md,
            borderRadius: radii.md,
            backgroundColor: colors.ink,
            opacity: value.trim() === '' ? 0.4 : 1,
          }}
        >
          <AlarmClock size={15} color={colors.paperRaised} />
          <Text style={{ ...typography.label, fontSize: textMin + 1, color: colors.paperRaised }}>
            {at === null ? verb : `${verb} until ${formatWakeAt(at)}`}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}
