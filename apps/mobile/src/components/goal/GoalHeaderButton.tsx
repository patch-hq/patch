import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { goalFraction } from '@patch/wire';
import type { ChatRow } from '@patch/client';
import { fonts, radii, space, textMin, useTheme } from '../../lib/theme';
import { GoalSheet } from './GoalSheet';
import { goalChipOf } from './goalChip';

/**
 * The chat header's goal: a small mark and where the set is. The header is narrow, so the chat's title keeps
 * its room and the state is said in the goal sheet, the timeline and the needs-you strip, not here.
 */
export function GoalHeaderButton({ row }: { row: ChatRow | undefined }): React.ReactElement | null {
  const colors = useTheme();
  const [open, setOpen] = React.useState(false);
  const set = row?.goalSet;
  if (!row || !set) return null;
  const chip = goalChipOf(row, set);
  return (
    <>
      <Pressable
        testID="goal-chip"
        accessibilityRole="button"
        accessibilityLabel={`Goal ${goalFraction(set)}${chip ? `, ${chip.label}` : ''}`}
        onPress={() => setOpen(true)}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.xs,
          flexShrink: 0,
          marginRight: space.xs,
          paddingHorizontal: space.sm,
          paddingVertical: space.xs,
          borderRadius: radii.radius,
          borderWidth: 1,
          borderColor: colors.divider,
          backgroundColor: colors.bgElevated,
        }}
      >
        <View
          style={{
            width: 16,
            height: 16,
            borderRadius: radii.pill,
            borderWidth: 2,
            borderColor: colors.leaf,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <View
            style={{ width: 6, height: 6, borderRadius: radii.pill, backgroundColor: colors.leaf }}
          />
        </View>
        {set.goals.length > 1 ? (
          <Text style={{ color: colors.ink3, fontSize: textMin, fontFamily: fonts.bodyBold }}>
            {goalFraction(set)}
          </Text>
        ) : null}
      </Pressable>
      {open ? <GoalSheet row={row} set={set} onClose={() => setOpen(false)} /> : null}
    </>
  );
}
