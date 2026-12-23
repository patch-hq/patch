import React from 'react';
import { Pressable, Text } from 'react-native';
import { CloudOff, RefreshCw } from 'lucide-react-native';
import { useRouter, type Href } from 'expo-router';
import { lastSeenPhrase } from '@patch/wire';
import { useChatStore, useQueueStats, useStatusLine } from '@patch/client';
import { useActiveChatStore } from '../stores/activeChatStore';
import { clock } from './chat/status/useAwareItems';
import { space, typography, useTheme } from '../lib/theme';

/** The phone's one status line: the link, or the open chat's host, whichever is the reason nothing is moving (spec/12 § Offline). */
export function OfflineLine(): React.ReactElement | null {
  const colors = useTheme();
  const router = useRouter();
  const chatId = useActiveChatStore((s) => s.activeChatId);
  const chatStatus = useChatStore((s) =>
    chatId === null ? undefined : s.chats[chatId]?.chatStatus,
  );
  const status = useStatusLine(chatStatus);
  const { waiting } = useQueueStats();
  if (status === null) return null;
  const cantReach = status.kind === 'cant-reach';
  const Icon = status.kind === 'updating' ? RefreshCw : CloudOff;
  return (
    <Pressable
      testID="offline-line"
      disabled={!cantReach}
      accessibilityRole={cantReach ? 'button' : undefined}
      onPress={() => router.push('/settings/connection' as Href)}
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
      <Icon size={16} color={colors.ink3} />
      <Text style={{ color: colors.ink3, ...typography.meta }}>
        {status.kind === 'host-offline'
          ? `${status.text}. ${lastSeenPhrase(clock(status.lastSeenAt))}`
          : status.text}
      </Text>
      {waiting > 0 ? (
        <Text
          testID="offline-waiting"
          style={{ marginLeft: 'auto', color: colors.inkFaint, ...typography.meta }}
        >
          {`${waiting} waiting to send`}
        </Text>
      ) : null}
    </Pressable>
  );
}
