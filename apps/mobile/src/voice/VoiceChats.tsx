// Patch Voice's Chats (spec/07 § Voice-only app → What it shows; design/voice-only-app/index.html):
// the Manager card with Call and Hands-free, then the account's chats latest activity
// first, each with a Call button. No search, composer, tabs or new chat. The system
// navigation bar is cleared once, by the root frame.

import React from 'react';
import { FlatList, Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Bot, Ear, Phone, Settings } from 'lucide-react-native';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
import { AppUpdateBanner } from '../components/AppUpdateBanner';
import { deriveChatTitle } from '../lib/labels';
import { radii, space, TAP_TARGET, typography, useTheme } from '../lib/theme';
import { useChatStore } from '../stores/chatStore';
import { useRosterVersion } from '../stores/rosterIndex';
import { useHostNames } from '../stores/presenceStore';
import { isRunning, type ChatRow } from '../stores/types';
import { chatSubtitle, voiceChatList } from './chatList';
import { placeCall } from './placeCall';

function useCall(): (chatId: string, mode: 'call' | 'hands-free') => void {
  const router = useRouter();
  return React.useCallback(
    (chatId, mode) => {
      void placeCall(chatId, mode).then((calling) => {
        if (calling !== null) router.push({ pathname: '/voice/call', params: { chatId: calling } });
      });
    },
    [router],
  );
}

function ManagerCard({
  row,
  call,
}: {
  row: ChatRow;
  call: ReturnType<typeof useCall>;
}): React.ReactElement {
  const colors = useTheme();
  const pill = {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
    height: 42,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.accentSoft,
    backgroundColor: colors.paperRaised,
  } as const;
  return (
    <View
      testID="voice-manager-card"
      style={{
        marginHorizontal: space.md,
        marginTop: space.xs,
        marginBottom: space.lg - 2,
        padding: space.lg,
        gap: space.md + 2,
        backgroundColor: colors.accentTint,
        borderColor: colors.accentSoft,
        borderWidth: 1,
        borderRadius: radii.lg + 2,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md + 2 }}>
        <View
          style={{
            width: 46,
            height: 46,
            borderRadius: 23,
            backgroundColor: colors.paperRaised,
            borderWidth: 1,
            borderColor: colors.accentSoft,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Bot size={24} color={colors.leafSoft} />
        </View>
        <Text style={{ ...typography.title, color: colors.ink }}>{row.name ?? 'Manager'}</Text>
      </View>
      <View style={{ flexDirection: 'row', gap: space.sm + 2 }}>
        <Pressable
          testID="voice-manager-call"
          onPress={() => call(row.chatId, 'call')}
          accessibilityRole="button"
          accessibilityLabel="Call Manager"
          style={pill}
        >
          <Phone size={18} color={colors.ink} />
          <Text style={{ ...typography.rowTitle, color: colors.ink }}>Call</Text>
        </Pressable>
        <Pressable
          testID="voice-manager-hands-free"
          onPress={() => call(row.chatId, 'hands-free')}
          accessibilityRole="button"
          accessibilityLabel="Hands-free with Manager"
          style={pill}
        >
          <Ear size={18} color={colors.ink} />
          <Text style={{ ...typography.rowTitle, color: colors.ink }}>Hands-free</Text>
        </Pressable>
      </View>
    </View>
  );
}

function ChatLine({
  row,
  hostNames,
  call,
}: {
  row: ChatRow;
  hostNames: Record<string, string>;
  call: ReturnType<typeof useCall>;
}): React.ReactElement {
  const colors = useTheme();
  const running = isRunning(row);
  const title = deriveChatTitle(row);
  return (
    <View
      testID={`voice-chat-${row.chatId}`}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.md - 2,
        paddingVertical: space.sm,
        paddingHorizontal: space.lg,
      }}
    >
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          {running ? (
            <View
              testID={`voice-chat-running-${row.chatId}`}
              accessibilityLabel="Running"
              style={{
                width: 8,
                height: 8,
                borderRadius: 4,
                backgroundColor: colors.leaf,
                marginRight: space.sm - 2,
              }}
            />
          ) : null}
          <Text numberOfLines={1} style={{ ...typography.rowTitle, flex: 1, color: colors.ink }}>
            {title}
          </Text>
        </View>
        <Text numberOfLines={1} style={{ ...typography.secondary, color: colors.ink3 }}>
          {chatSubtitle(row, hostNames)}
        </Text>
      </View>
      <Pressable
        testID={`voice-call-${row.chatId}`}
        onPress={() => call(row.chatId, 'call')}
        accessibilityRole="button"
        accessibilityLabel={`Call ${title}`}
        style={{
          width: TAP_TARGET - 4,
          height: TAP_TARGET - 4,
          borderRadius: (TAP_TARGET - 4) / 2,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: colors.accentTint,
          borderWidth: 1,
          borderColor: colors.accentSoft,
        }}
      >
        <Phone size={20} color={colors.leafSoft} />
      </Pressable>
    </View>
  );
}

export function VoiceChats(): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const call = useCall();
  // `chats` is one object the store writes to in place, so selecting it never re-renders:
  // take a copy whenever the roster's structure, names or status move (stores/rosterIndex.ts).
  const structure = useRosterVersion('structure');
  const titles = useRosterVersion('titles');
  const status = useRosterVersion('status');
  const chats = React.useMemo(
    () => ({ ...useChatStore.getState().chats }),
    [structure, titles, status],
  );
  const hostNames = useHostNames();
  const manager = chats[SPECIAL_THREAD_IDS.manager];
  const rows = React.useMemo(() => voiceChatList(chats), [chats]);
  return (
    <View testID="voice-chats" style={{ flex: 1, backgroundColor: colors.paper }}>
      <View
        style={{
          height: TAP_TARGET,
          flexDirection: 'row',
          alignItems: 'center',
          paddingLeft: space.lg,
        }}
      >
        <Text style={{ ...typography.wordmark, color: colors.ink }}>patch</Text>
        <Pressable
          testID="voice-settings-open"
          onPress={() => router.push('/voice/settings')}
          accessibilityRole="button"
          accessibilityLabel="Settings"
          style={{
            marginLeft: 'auto',
            width: TAP_TARGET,
            height: TAP_TARGET,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Settings size={22} color={colors.ink} />
        </Pressable>
      </View>
      <AppUpdateBanner />
      <FlatList
        data={rows}
        keyExtractor={(r) => r.chatId}
        ListHeaderComponent={manager ? <ManagerCard row={manager} call={call} /> : undefined}
        renderItem={({ item }) => <ChatLine row={item} hostNames={hostNames} call={call} />}
      />
    </View>
  );
}
