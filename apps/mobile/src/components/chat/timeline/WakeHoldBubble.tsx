import React from 'react';
import { Text } from 'react-native';
import { wakeHoldText } from '@patch/wire';
import { space, textMin, useTheme } from '../../../lib/theme';
import { type ChatRow, useHostName } from '@patch/client';

/** The turn is held because its host is in a dark wake (lid shut, waking briefly for maintenance). */
export function WakeHoldBubble({ row }: { row: ChatRow }): React.ReactElement | null {
  const colors = useTheme();
  const host = useHostName(row.hostId);
  if (row.waitingForWakeSince == null || host === null) return null;
  return (
    <Text
      testID="wake-hold-bar"
      style={{ fontSize: textMin, color: colors.ink3, marginBottom: space.sm }}
    >
      {wakeHoldText(host)}
    </Text>
  );
}
