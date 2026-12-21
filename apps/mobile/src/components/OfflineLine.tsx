import React from 'react';
import { Text, View } from 'react-native';
import { CloudOff } from 'lucide-react-native';
import { useLinkDown, usePreference, usePresenceStore, useQueueStats } from '@patch/client';
import { space, typography, useTheme } from '../lib/theme';

/** The one line the phone shows while the link is down: Offline, or the restart the server announced. */
export function OfflineLine(): React.ReactElement | null {
  const colors = useTheme();
  const down = useLinkDown();
  const restarting = usePresenceStore((s) => s.restarting);
  const autoUpdate = usePreference((p) => p.autoUpdateHosts !== false);
  const { waiting } = useQueueStats();
  if (!down) return null;
  const label = restarting
    ? `Restarting${autoUpdate && restarting.version ? ` into ${restarting.version}` : ''}`
    : 'Offline';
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
