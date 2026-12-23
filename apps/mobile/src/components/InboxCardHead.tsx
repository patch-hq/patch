// The head every card in the Inbox shares (spec/15 § Inbox and reports): the
// chat, how long ago, the card's own way of being cleared, and Open chat.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { ArrowUpRight, type LucideIcon } from 'lucide-react-native';
import { agoLabel } from '../lib/agoLabel';
import { fonts, space, textMin, useTheme } from '../lib/theme';

export function CardIcon({
  testID,
  label,
  hint,
  icon: Icon,
  disabled = false,
  onPress,
}: {
  testID: string;
  label: string;
  hint?: string;
  icon: LucideIcon;
  disabled?: boolean;
  onPress: () => void;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      disabled={disabled}
      onPress={onPress}
      style={{
        width: 44,
        height: 44,
        alignItems: 'center',
        justifyContent: 'center',
        opacity: disabled ? 0.35 : 1,
      }}
    >
      <Icon size={20} color={colors.ink2} />
    </Pressable>
  );
}

export function InboxCardHead({
  title,
  at,
  onOpenChat,
  children,
}: {
  title: string;
  at: number;
  onOpenChat: () => void;
  children: React.ReactNode;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', paddingLeft: space.lg }}>
      <Text
        testID="inbox-title"
        numberOfLines={1}
        style={{ flex: 1, color: colors.ink2, fontFamily: fonts.bodyBold, fontSize: textMin }}
      >
        {title}
      </Text>
      <Text style={{ color: colors.ink3, fontSize: textMin, marginLeft: space.sm }}>
        {agoLabel(at)}
      </Text>
      {children}
      <CardIcon
        testID="inbox-open-chat"
        label="Open chat"
        icon={ArrowUpRight}
        onPress={onOpenChat}
      />
    </View>
  );
}
