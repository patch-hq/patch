import React from 'react';
import { Text, View } from 'react-native';
import { CloudOff } from 'lucide-react-native';
import { useOfflineLabel, useQueueStats } from '@patch/client';
import { space, typography, useTheme } from '../lib/theme';

/** The one line the phone shows while the link is down, saying which of the reasons it is. */
export function OfflineLine(): React.ReactElement | null {
  const colors = useTheme();
  const label = useOfflineLabel();
  const { waiting } = useQueueStats();
  if (label === null) return null;
  return (
    <View
      testID="offline-line"
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.sm,
        paddingHorizontal: space.md,
        paddingVertical: space.xs,
        backgroundColor: colors.bgSoft,
        borderBottomWidth: 1,
        borderBottomColor: colors.lineSoft,
      }}
    >
      <CloudOff size={16} color={colors.ink3} />
      <Text style={{ color: colors.ink3, ...typography.meta }}>{label}</Text>
      {waiting > 0 ? (
        <Text
          testID="offline-waiting"
          style={{ marginLeft: 'auto', color: colors.inkFaint, ...typography.meta }}
        >
          {`${waiting} waiting to send`}
        </Text>
      ) : null}
    </View>
  );
}
