import React from 'react';
import { Text, View } from 'react-native';
import { TriangleAlert } from 'lucide-react-native';
import { describeHostStrain } from '@patch/wire';
import { useChatStore, usePresenceStore } from '@patch/client';
import { useActiveChatStore } from '../stores/activeChatStore';
import { space, typography, useTheme } from '../lib/theme';

/** A warning under the status line while the open chat's host is short of disk space, memory or CPU (spec/03 § Host health). */
export function HostStrainLine(): React.ReactElement | null {
  const colors = useTheme();
  const chatId = useActiveChatStore((s) => s.activeChatId);
  const hostId = useChatStore((s) => (chatId === null ? undefined : s.chats[chatId]?.hostId));
  const host = usePresenceStore((s) => (hostId === undefined ? undefined : s.hosts[hostId]?.host));
  if (!host || !host.strain || host.strain.length === 0) return null;
  const { text, critical } = describeHostStrain(host.hostName, host.strain);
  const tone = critical ? colors.red : colors.ink2;
  return (
    <View
      testID="host-strain-line"
      accessibilityRole={critical ? 'alert' : undefined}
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
      <TriangleAlert size={16} color={tone} />
      <Text style={{ flex: 1, color: tone, ...typography.meta }}>{text}</Text>
    </View>
  );
}
