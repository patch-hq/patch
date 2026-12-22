import React from 'react';
import { Text, View } from 'react-native';
import { goalStateChip, type GoalChipTone, type GoalSetView } from '@patch/wire';
import type { ChatRow } from '@patch/client';
import { fonts, radii, space, textMin, useTheme, type ThemeColors } from '../../lib/theme';

const TONE = (c: ThemeColors): Record<GoalChipTone, { bg: string; fg: string }> => ({
  wait: { bg: c.bgSoft, fg: c.ink2 },
  you: { bg: c.permissionTint, fg: c.permission },
  bad: { bg: c.dangerTint, fg: c.red },
  ok: { bg: c.accentTint, fg: c.leafSoft },
});

/** The state of a goal set as a chip; nothing while it is simply being worked on. */
export function goalChipOf(row: ChatRow, set: GoalSetView): ReturnType<typeof goalStateChip> {
  return goalStateChip(set, row.chatStatus?.state === 'waiting_for_user');
}

export function GoalStateChip({
  chip,
}: {
  chip: NonNullable<ReturnType<typeof goalStateChip>>;
}): React.ReactElement {
  const colors = useTheme();
  const { bg, fg } = TONE(colors)[chip.tone];
  return (
    <View
      testID="goal-state"
      style={{
        backgroundColor: bg,
        borderRadius: radii.pill,
        paddingHorizontal: space.sm,
        paddingVertical: 2,
      }}
    >
      <Text style={{ color: fg, fontSize: textMin, fontFamily: fonts.bodyBold }} numberOfLines={1}>
        {chip.label}
      </Text>
    </View>
  );
}
