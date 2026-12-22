// What the goal button opens (spec/04 § Goals): the goals in order, the current goal's checklist
// with the judge's notes, the last check with a way into the judge's chat, Edit and Clear.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { goalSetOpen, type GoalSetView } from '@patch/wire';
import type { ChatRow } from '@patch/client';
import { writeGoal } from '../../lib/chatMeta';
import { fonts, radii, space, textMin, typography, useTheme } from '../../lib/theme';
import { Sheet } from '../ui/Sheet';
import { SheetHeader } from '../ui/SheetHeader';
import { showGoalEditor } from './GoalEditorSheet';
import { JudgeSheet } from './JudgeSheet';

const CHECK_LABEL = {
  complete: 'Complete',
  not_complete: 'Not complete',
  waiting: 'Waiting',
  failed: 'Check failed',
} as const;

export function GoalSheet({
  row,
  set,
  onClose,
}: {
  row: ChatRow;
  set: GoalSetView;
  onClose: () => void;
}): React.ReactElement {
  const colors = useTheme();
  const [judging, setJudging] = React.useState(false);
  const current = set.goals[Math.min(set.current, set.goals.length - 1)]!;
  const check = set.lastCheck;
  return (
    <Sheet testID="goal-sheet" onClose={onClose}>
      <SheetHeader
        title="Goal"
        action={
          goalSetOpen(set) ? (
            <Pressable
              testID="goal-edit-link"
              accessibilityRole="button"
              hitSlop={8}
              onPress={() => {
                onClose();
                showGoalEditor({ chatId: row.chatId });
              }}
              style={{
                paddingHorizontal: space.md,
                paddingVertical: space.sm,
                borderRadius: radii.radius,
                borderWidth: 1,
                borderColor: colors.divider,
              }}
            >
              <Text style={{ ...typography.label, color: colors.ink }}>Edit</Text>
            </Pressable>
          ) : null
        }
      />
      <View testID="goal-detail" style={{ gap: space.sm }}>
        {set.goals.map((goal, i) => {
          const isCurrent = goal === current && !goal.complete;
          return (
            <View key={goal.id} testID="goal-list-goal" style={{ gap: space.xs }}>
              <View style={{ flexDirection: 'row', gap: space.md, alignItems: 'center' }}>
                <View
                  style={{
                    width: 22,
                    height: 22,
                    borderRadius: radii.pill,
                    borderWidth: 1.5,
                    alignItems: 'center',
                    justifyContent: 'center',
                    borderColor: goal.complete || isCurrent ? colors.leaf : colors.divider,
                    backgroundColor: goal.complete ? colors.leaf : 'transparent',
                  }}
                >
                  <Text
                    style={{
                      fontSize: textMin,
                      color: goal.complete ? colors.onAccent : colors.ink3,
                    }}
                  >
                    {goal.complete ? '✓' : i + 1}
                  </Text>
                </View>
                <Text
                  style={{
                    flex: 1,
                    ...typography.body,
                    fontFamily: isCurrent ? fonts.bodyBold : fonts.body,
                    color: goal.complete ? colors.ink3 : colors.ink,
                  }}
                >
                  {goal.title}
                </Text>
              </View>
              {isCurrent
                ? goal.items.map((item) => (
                    <View
                      key={item.id}
                      testID={`goal-item-${item.mark}`}
                      style={{ flexDirection: 'row', gap: space.sm, paddingLeft: 34 }}
                    >
                      <Text style={{ color: item.mark === 'done' ? colors.leaf : colors.ink3 }}>
                        {item.mark === 'done' ? '✓' : '○'}
                      </Text>
                      <Text style={{ flex: 1, ...typography.secondary, color: colors.ink }}>
                        {item.text}
                        {item.note ? (
                          <Text style={{ color: colors.ink3 }}>{`\n${item.note}`}</Text>
                        ) : null}
                      </Text>
                    </View>
                  ))
                : null}
            </View>
          );
        })}
      </View>
      {check ? (
        <View testID="goal-last-check" style={{ gap: space.xs, marginTop: space.md }}>
          <Text style={{ ...typography.sectionHeader, color: colors.ink3 }}>Last check</Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
            <Text
              style={{
                ...typography.label,
                flex: 1,
                color: check.result === 'failed' ? colors.red : colors.ink2,
              }}
            >
              {CHECK_LABEL[check.result]}
            </Text>
            {current.judgeChatId ? (
              <Pressable
                testID="goal-judge-open"
                accessibilityRole="button"
                hitSlop={8}
                onPress={() => setJudging(true)}
              >
                <Text style={{ ...typography.label, color: colors.leaf }}>Open</Text>
              </Pressable>
            ) : null}
          </View>
          {check.message ? (
            <Text
              style={{ ...typography.secondary, color: colors.ink2 }}
            >{`“${check.message}”`}</Text>
          ) : null}
        </View>
      ) : null}
      <Pressable
        testID="goal-clear-btn"
        accessibilityRole="button"
        onPress={() => {
          onClose();
          void writeGoal(row.chatId, null);
        }}
        style={{ marginTop: space.lg, alignSelf: 'flex-start' }}
      >
        <Text style={{ ...typography.label, color: colors.red }}>Clear goal</Text>
      </Pressable>
      {judging && current.judgeChatId ? (
        <JudgeSheet
          chatId={row.chatId}
          judgeChatId={current.judgeChatId}
          onClose={() => setJudging(false)}
        />
      ) : null}
    </Sheet>
  );
}
