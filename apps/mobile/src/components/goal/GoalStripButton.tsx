import React from 'react';
import { Pressable, Text } from 'react-native';
import { Target } from 'lucide-react-native';
import { goalFraction, goalStateChip } from '@patch/wire';
import { sendGoalEdit, type ChatRow } from '@patch/client';
import { space, typography, useTheme } from '../../lib/theme';
import { stripChip } from '../chat/status/StatusStrip';
import { showGoal } from './GoalSheet';
import { GoalStateChip } from './goalChip';

/** The goal on the status strip: the steps done, and its state when it is not simply being worked on. */
export function GoalStripButton({ row }: { row: ChatRow }): React.ReactElement {
  const colors = useTheme();
  const { chatId, goalSet: set } = row;
  // An edit the app was closed on is sent when its chat is next opened.
  React.useEffect(() => sendGoalEdit(chatId), [chatId]);
  const count = set && goalFraction(set);
  const chip = set && goalStateChip(set);
  return (
    <Pressable
      testID="goal-chip"
      accessibilityRole="button"
      accessibilityLabel={['Goal', count, chip?.label].filter(Boolean).join(', ')}
      onPress={() => showGoal(chatId)}
      style={{ ...stripChip(colors.paperRaised), paddingRight: chip ? space.sm : space.md }}
    >
      <Target size={14} color={set ? colors.leaf : colors.ink3} />
      <Text
        style={{
          ...typography.meta,
          color: set ? colors.ink2 : colors.ink3,
          fontVariant: ['tabular-nums'],
        }}
      >
        {count ?? 'Goal'}
      </Text>
      {chip ? <GoalStateChip chip={chip} /> : null}
    </Pressable>
  );
}
