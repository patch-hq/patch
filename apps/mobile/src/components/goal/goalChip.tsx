import React from 'react';
import { Text, View } from 'react-native';
import type { goalStateChip, GoalChipTone } from '@patch/wire';
import { fonts, radii, space, textMin, useTheme, type ThemeColors } from '../../lib/theme';

const TONE = (c: ThemeColors): Record<GoalChipTone, { bg: string; fg: string }> => ({
  busy: { bg: c.bgSoft, fg: c.ink2 },
  wait: { bg: c.permissionTint, fg: c.permission },
  ok: { bg: c.accentTint, fg: c.leafSoft },
});

/** The state of a goal beside it. */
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
