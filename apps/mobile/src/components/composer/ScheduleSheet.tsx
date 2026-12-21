import React from 'react';
import { View } from 'react-native';
import { SnoozeCustomStep } from '../SnoozeCustomStep';
import { Sheet } from '../ui/Sheet';
import { SheetHeader } from '../ui/SheetHeader';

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
  return (
    <Sheet testID="schedule-sheet" onClose={onClose} visible={visible}>
      <SheetHeader title="Schedule send" />
      <View>
        <SnoozeCustomStep verb="Schedule" onPick={onPick} />
      </View>
    </Sheet>
  );
}
