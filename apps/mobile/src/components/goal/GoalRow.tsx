// What a goal's status row opens to (spec/04 § Goals, spec/15 § Status bars): the
// goals in order with their checklists, one quiet line of totals, and Edit goal.
// A finished set is the same row. The folded line is the status item's own.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import {
  GOAL_STRICTNESS_LABELS,
  count,
  goalTitle,
  type GoalMark,
  type GoalSetView,
} from '@patch/wire';
import { fonts, space, textMin, useTheme } from '../../lib/theme';
import { showGoalEditor } from './GoalEditorSheet';

const GLYPH: Record<GoalMark, string> = { open: '○', done: '✓', needs_you: '○' };

export function GoalRow({ chatId, set }: { chatId: string; set: GoalSetView }): React.ReactElement {
  const colors = useTheme();
  const markColor: Record<GoalMark, string> = {
    open: colors.ink2,
    done: colors.ink3,
    needs_you: colors.waiting,
  };
  return (
    <View testID="goal-detail" style={{ gap: space.sm }}>
      {set.goals.map((goal, i) => (
        <View key={goal.id} testID="goal-list-goal" style={{ gap: space.xs }}>
          <Text
            style={{
              color: i === set.current ? colors.ink : colors.ink2,
              fontSize: textMin,
              fontFamily: i === set.current ? fonts.bodyMedium : fonts.body,
            }}
          >
            {`${goal.outcome === 'met' ? '✓' : '○'} ${goalTitle(goal)}`}
          </Text>
          {goal.items.map((item) => (
            <Text
              key={item.id}
              testID={`goal-item-${item.mark}`}
              style={{ color: markColor[item.mark], fontSize: textMin, paddingLeft: space.lg }}
            >
              {`${GLYPH[item.mark]} ${item.text}`}
            </Text>
          ))}
        </View>
      ))}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
        <Text style={{ color: colors.ink3, fontSize: textMin, flex: 1 }}>
          {`${count(set.checks, 'check')} · ${GOAL_STRICTNESS_LABELS[set.strictness].label}`}
        </Text>
        <Pressable
          testID="goal-edit-link"
          accessibilityRole="button"
          hitSlop={8}
          onPress={() => showGoalEditor({ chatId })}
        >
          <Text style={{ color: colors.leaf, fontSize: textMin, fontFamily: fonts.bodyMedium }}>
            Edit goal
          </Text>
        </Pressable>
      </View>
    </View>
  );
}
