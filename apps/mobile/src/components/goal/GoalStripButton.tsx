import React from 'react';
import { Pressable, Text } from 'react-native';
import { Target } from 'lucide-react-native';
import { goalFraction } from '@patch/wire';
import type { ChatRow } from '@patch/client';
import { space, typography, useTheme } from '../../lib/theme';
import { stripChip } from '../chat/status/StatusStrip';
import { GoalSheet } from './GoalSheet';
import { GoalStateChip, goalChipOf } from './goalChip';

/** The goal on the status strip: where the set is, and its state when it is not simply being worked on. */
export function GoalStripButton({ row }: { row: ChatRow }): React.ReactElement | null {
  const colors = useTheme();
  const [open, setOpen] = React.useState(false);
  const set = row.goalSet;
  if (!set) return null;
  const chip = goalChipOf(row, set);
  return (
    <>
      <Pressable
        testID="goal-chip"
        accessibilityRole="button"
        accessibilityLabel={`Goal ${goalFraction(set)}${chip ? `, ${chip.label}` : ''}`}
        onPress={() => setOpen(true)}
        style={{ ...stripChip(colors.paperRaised), paddingRight: chip ? space.sm : space.md }}
      >
        <Target size={14} color={colors.leaf} />
        <Text style={{ ...typography.meta, color: colors.ink2, fontVariant: ['tabular-nums'] }}>
          {set.goals.length > 1 ? goalFraction(set) : 'Goal'}
        </Text>
        {chip ? <GoalStateChip chip={chip} /> : null}
      </Pressable>
      {open ? <GoalSheet row={row} set={set} onClose={() => setOpen(false)} /> : null}
    </>
  );
}
