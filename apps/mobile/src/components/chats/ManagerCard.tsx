import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Bot, Ear, Phone } from 'lucide-react-native';
import { badgeColor } from '../../lib/badge';
import { deriveBadge, type DisplayBadge } from '@patch/wire';
import { radii, space, typography, useTheme } from '../../lib/theme';
import { startCall, startVoiceCall } from '../../lib/voiceCall';
import { releaseVoiceNoteIfHeld, startVoiceNote } from '../../lib/voiceNote';
import { type ChatRow, useChatRow, useSettled, ROW_SETTLE_MS } from '@patch/client';
import { previewLine } from '../../lib/badge';

// Manager card — the fixed slot at the top of the list, drawn as its own card
// rather than a chat row (spec/15 ## Chats tab §1): an avatar, the name, the
// last message, the Manager's status, and Call / Hands-free buttons that start
// the same sessions the Manager chat's top bar does. Tap opens the Manager
// thread; tap-and-hold sends a voice note to it (the Voice tab's gesture). It
// does NOT reuse ChatRowItem, whose status badge and Pin/Delete sheet are both
// wrong for the fixed Manager slot.
const MANAGER_STATUS: Record<DisplayBadge, string> = {
  working: 'Working',
  permission: 'Waiting on you',
  errored: 'Failed',
  signin: 'Needs sign-in',
  paused: 'Paused',
  waiting: 'Waiting',
  away: 'Host away',
  done: 'New reply',
  agents: 'Agents running',
  background: 'Background job',
  monitoring: 'Monitoring',
  read: 'Idle',
};

export function ManagerRow({ chatId }: { chatId: string }): React.ReactElement | null {
  const row = useChatRow(chatId);
  return row === undefined ? null : <ManagerCard row={row} />;
}

function ManagerCard({ row }: { row: ChatRow }): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const preview = useSettled(previewLine(row), ROW_SETTLE_MS);
  const badge = deriveBadge(row);
  const statusColor = badgeColor(badge, colors);
  const actionButton = {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: space.sm,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.accentSoft,
    backgroundColor: colors.paperRaised,
  } as const;
  const actionLabel = {
    ...typography.label,
    marginLeft: space.xs,
    color: colors.ink,
  } as const;
  return (
    <Pressable
      testID="manager-card"
      onPress={() => router.push(`/chats/${row.chatId}`)}
      onLongPress={() => startVoiceNote(row.chatId, 'hold')}
      onPressOut={() => releaseVoiceNoteIfHeld(row.chatId)}
      delayLongPress={350}
      accessibilityRole="button"
      accessibilityLabel="Open chat manager"
      style={{
        marginHorizontal: space.lg,
        marginBottom: space.md,
        padding: space.md,
        backgroundColor: colors.accentTint,
        borderColor: colors.accentSoft,
        borderWidth: 1,
        borderRadius: radii.lg,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <View
          testID="manager-avatar"
          style={{
            width: 44,
            height: 44,
            borderRadius: 22,
            backgroundColor: colors.paperRaised,
            borderWidth: 1,
            borderColor: colors.accentSoft,
            alignItems: 'center',
            justifyContent: 'center',
            marginRight: space.md,
          }}
        >
          <Bot size={24} color={colors.leafSoft} />
        </View>
        <View style={{ flex: 1 }}>
          <View style={{ flexDirection: 'row', alignItems: 'baseline' }}>
            <Text
              numberOfLines={1}
              style={{ ...typography.rowTitle, flex: 1, fontSize: 17, color: colors.ink }}
            >
              {row.name ?? 'Manager'}
            </Text>
            <Text
              testID="manager-status"
              numberOfLines={1}
              style={{
                ...typography.meta,
                flexShrink: 0,
                marginLeft: space.sm,
                color: statusColor,
              }}
            >
              {MANAGER_STATUS[badge]}
            </Text>
          </View>
          <Text
            numberOfLines={2}
            style={{ ...typography.secondary, color: colors.ink2, marginTop: 2 }}
          >
            {preview}
          </Text>
        </View>
      </View>
      <View style={{ flexDirection: 'row', marginTop: space.md, gap: space.sm }}>
        <Pressable
          onPress={() => void startCall(row.chatId)}
          accessibilityRole="button"
          accessibilityLabel="Call Manager"
          style={actionButton}
        >
          <Phone size={16} color={colors.ink} />
          <Text style={actionLabel}>Call</Text>
        </Pressable>
        <Pressable
          onPress={() => startVoiceCall(row.chatId, 'hands-free')}
          accessibilityRole="button"
          accessibilityLabel="Hands-free with Manager"
          style={actionButton}
        >
          <Ear size={16} color={colors.ink} />
          <Text style={actionLabel}>Hands-free</Text>
        </Pressable>
      </View>
    </Pressable>
  );
}
