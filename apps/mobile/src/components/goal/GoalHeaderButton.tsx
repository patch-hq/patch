import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { goalFraction } from '@patch/wire';
import type { ChatRow } from '@patch/client';
import { fonts, radii, space, textMin, useTheme } from '../../lib/theme';
import { GoalSheet } from './GoalSheet';
import { GoalStateChip, goalChipOf } from './goalChip';

/** The chat header's goal: where the set is and, only when it is not simply working, its state. Opens the goal sheet. */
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
        accessibilityLabel={`Goal ${goalFraction(set)}`}
        onPress={() => setOpen(true)}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.sm,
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
        {chip ? <GoalStateChip chip={chip} /> : null}
      </Pressable>
      {open ? <GoalSheet row={row} set={set} onClose={() => setOpen(false)} /> : null}
    </>
  );
}
