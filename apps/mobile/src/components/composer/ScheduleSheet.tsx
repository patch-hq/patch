import React from 'react';
import { Modal, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { fixed, radii, space, typography, useTheme } from '../../lib/theme';
import { SnoozeCustomStep } from '../SnoozeCustomStep';

/** Pick the time a message is sent at: the snooze sheet's typed input, in a bottom sheet. */
export function ScheduleSheet({
  visible,
  onPick,
  onClose,
}: {
  visible: boolean;
  onPick(at: number): void;
  onClose(): void;
}): React.ReactElement {
  const colors = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable
        testID="schedule-sheet-backdrop"
        onPress={onClose}
        style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: fixed.backdrop }}
      >
        <Pressable
          onPress={() => undefined}
          style={{
            gap: space.md,
            padding: space.lg,
            paddingBottom: space.lg + insets.bottom,
            borderTopLeftRadius: radii.lg,
            borderTopRightRadius: radii.lg,
            backgroundColor: colors.paperRaised,
          }}
        >
          <Text style={{ ...typography.title, color: colors.ink }}>Schedule send</Text>
          <View>
            <SnoozeCustomStep verb="Schedule" onPick={onPick} />
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
