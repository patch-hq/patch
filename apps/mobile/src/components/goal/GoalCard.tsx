import React, { type Dispatch } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { X } from 'lucide-react-native';
import type { GoalEditorAction, GoalInput } from '@patch/wire';
import { randomUUID } from 'expo-crypto';
import { radii, space, textMin, typography, useTheme } from '../../lib/theme';

/** One goal: its number, the title, the checklist and the judge's instructions. */
export function GoalCard({
  goal,
  number,
  removable,
  dispatch,
}: {
  goal: GoalInput;
  number: number;
  removable: boolean;
  dispatch: Dispatch<GoalEditorAction>;
}): React.ReactElement {
  const colors = useTheme();
  const goalId = goal.id;
  const [judging, setJudging] = React.useState(goal.instructions !== '');
  return (
    <View
      testID="goal-card"
      style={{
        flexDirection: 'row',
        gap: space.md,
        paddingVertical: space.md,
        borderTopWidth: 1,
        borderTopColor: colors.lineSoft,
      }}
    >
      <View
        style={{
          width: 24,
          height: 24,
          borderRadius: radii.pill,
          backgroundColor: colors.bgSoft,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Text style={{ fontSize: textMin, color: colors.ink2 }}>{number}</Text>
      </View>
      <View style={{ flex: 1, gap: space.xs }}>
        <TextInput
          testID="goal-text"
          accessibilityLabel="Goal"
          placeholder="What should this chat get done?"
          placeholderTextColor={colors.ink3}
          value={goal.title}
          onChangeText={(title) => dispatch({ type: 'setTitle', goalId, title })}
          multiline
          style={{ ...typography.body, color: colors.ink, textAlignVertical: 'top', padding: 0 }}
        />
        {goal.items.map((item) => (
          <View key={item.id} style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
            <Text style={{ color: colors.ink3 }}>○</Text>
            <TextInput
              testID="goal-item"
              accessibilityLabel="Item"
              value={item.text}
              autoFocus={item.text === ''}
              onChangeText={(text) => dispatch({ type: 'setItem', goalId, itemId: item.id, text })}
              style={{ ...typography.secondary, color: colors.ink2, flex: 1, padding: 0 }}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Remove item"
              hitSlop={8}
              onPress={() => dispatch({ type: 'removeItem', goalId, itemId: item.id })}
            >
              <X size={14} color={colors.ink3} />
            </Pressable>
          </View>
        ))}
        <Pressable
          testID="goal-add-item"
          accessibilityRole="button"
          onPress={() => dispatch({ type: 'addItem', goalId, id: randomUUID() })}
        >
          <Text style={{ color: colors.leaf, fontSize: textMin }}>+ Item</Text>
        </Pressable>
        {judging ? (
          <TextInput
            testID="goal-instructions"
            accessibilityLabel="Judge instructions for this goal"
            placeholder="Judge instructions for this goal"
            placeholderTextColor={colors.ink3}
            value={goal.instructions}
            autoFocus={goal.instructions === ''}
            onChangeText={(instructions) =>
              dispatch({ type: 'setInstructions', goalId, instructions })
            }
            multiline
            style={{ ...typography.secondary, color: colors.ink2, padding: 0 }}
          />
        ) : (
          <Pressable
            testID="goal-add-instructions"
            accessibilityRole="button"
            onPress={() => setJudging(true)}
          >
            <Text style={{ color: colors.leaf, fontSize: textMin }}>+ Judge instructions</Text>
          </Pressable>
        )}
      </View>
      {removable ? (
        <Pressable
          testID="goal-remove"
          accessibilityRole="button"
          accessibilityLabel="Remove goal"
          hitSlop={8}
          onPress={() => dispatch({ type: 'removeGoal', goalId })}
        >
          <X size={16} color={colors.ink3} />
        </Pressable>
      ) : null}
    </View>
  );
}
