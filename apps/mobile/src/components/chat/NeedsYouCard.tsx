// The chat's standing "Needs you" card, above the composer: what the agent declared
// it is blocked on (`patch_ask_human`, or a goal item that needs the user), one
// item per line. Typing a reply in the composer answers it. It is read straight
// off the chat's row, so it goes the moment the ask is resolved.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { goalSetOpen, goalTitle } from '@patch/wire';
import { useChatStore } from '../../stores/chatStore';
import { isAskOutstanding, pressAskDone, pressAskReject } from '../../lib/askDone';
import { fonts, radii, space, textMin, typography, useTheme } from '../../lib/theme';
import { ActionText } from './timeline/AskHumanCard';

export function NeedsYouCard({ chatId }: { chatId: string }): React.ReactElement | null {
  const colors = useTheme();
  const row = useChatStore((s) => s.chats[chatId]);
  if (!row || !isAskOutstanding(row) || !row.statusSummary) return null;
  const lines = row.statusItems?.length ? row.statusItems : [row.statusSummary];
  const set = row.goalSet;
  const asking = set && goalSetOpen(set) && set.phase === 'needs_you' ? set : null;
  return (
    <View
      testID="needs-you-card"
      style={{
        marginHorizontal: space.md,
        marginBottom: space.sm,
        padding: space.md,
        gap: space.sm,
        borderRadius: radii.md,
        borderWidth: 1,
        borderColor: colors.waitingTint,
        backgroundColor: colors.paperRaised,
      }}
    >
      <View style={{ flexDirection: 'row', gap: space.sm }}>
        <Text style={{ ...typography.label, color: colors.amber }}>Needs you</Text>
        {asking ? (
          <Text numberOfLines={1} style={{ color: colors.ink3, fontSize: textMin, flex: 1 }}>
            {`Goal: ${goalTitle(asking.goals[Math.min(asking.current, asking.goals.length - 1)]!)}`}
          </Text>
        ) : null}
      </View>
      <View testID="needs-you-text" style={{ gap: space.xs }}>
        {lines.map((line, i) => (
          <View key={i} style={{ flexDirection: 'row', gap: space.sm }}>
            <Text style={{ color: colors.ink3 }}>○</Text>
            <View style={{ flex: 1 }}>
              <ActionText text={line} />
            </View>
          </View>
        ))}
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: space.lg }}>
        <Pressable
          testID="needs-you-reject"
          accessibilityRole="button"
          hitSlop={8}
          onPress={() => pressAskReject(chatId)}
        >
          <Text style={{ color: colors.ink2, fontSize: textMin, fontFamily: fonts.bodyMedium }}>
            Reject
          </Text>
        </Pressable>
        <Pressable
          testID="needs-you-done"
          accessibilityRole="button"
          hitSlop={8}
          onPress={() => pressAskDone(chatId)}
        >
          <Text style={{ color: colors.leaf, fontSize: textMin, fontFamily: fonts.bodyMedium }}>
            I’ve done it
          </Text>
        </Pressable>
      </View>
    </View>
  );
}
