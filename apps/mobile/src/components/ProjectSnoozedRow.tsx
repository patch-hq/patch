// A project's snoozed chats as one plain row under it: "2 snoozed   back Thu 11:00".
// It opens the Snoozed section, where they are (spec/04 § Snooze).

import React from 'react';
import { Pressable, Text } from 'react-native';
import { AlarmClock } from 'lucide-react-native';
import { radii, space, typography, useTheme } from '../lib/theme';

export function ProjectSnoozedRow({
  folder,
  count,
  back,
  onPress,
}: {
  folder: string;
  count: string;
  back: string;
  onPress: () => void;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Pressable
      testID={`folder-snoozed-${folder}`}
      accessibilityRole="button"
      onPress={onPress}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.sm,
        paddingHorizontal: space.md,
        paddingVertical: space.md,
        borderRadius: radii.md,
      }}
    >
      <AlarmClock size={14} color={colors.ink3} />
      <Text style={{ ...typography.secondary, color: colors.ink3 }}>{count}</Text>
      <Text style={{ ...typography.meta, color: colors.ink3, marginLeft: 'auto' }}>{back}</Text>
    </Pressable>
  );
}
