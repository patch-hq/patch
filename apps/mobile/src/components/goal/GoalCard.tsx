import React, { type Dispatch } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { X } from 'lucide-react-native';
import type { GoalEditorAction, GoalInput, GoalKind } from '@patch/wire';
import { randomUUID } from 'expo-crypto';
import { radii, space, textMin, typography, useTheme } from '../../lib/theme';
import { Chip } from './Chip';

const KINDS: { kind: GoalKind; label: string }[] = [
  { kind: 'prose', label: 'Prose' },
  { kind: 'checklist', label: 'Checklist' },
];

/** One goal: its number (when there are several), the Prose/Checklist toggle, the text, and a checklist's items. */
export function GoalCard({
  goal,
  number,
  removable,
  dispatch,
}: {
  goal: GoalInput;
  number: number | null;
  removable: boolean;
  dispatch: Dispatch<GoalEditorAction>;
}): React.ReactElement {
  const colors = useTheme();
  const goalId = goal.id;
  const checklist = goal.kind === 'checklist';
  return (
    <View
      testID="goal-card"
      style={{
        gap: space.sm,
        padding: space.md,
        borderRadius: radii.radius,
        borderWidth: 1,
        borderColor: colors.divider,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
        {number !== null ? (
          <Text style={{ ...typography.label, color: colors.ink3 }}>{number}</Text>
        ) : null}
        <View style={{ flex: 1 }} />
        {KINDS.map(({ kind, label }) => (
          <Chip
            key={kind}
            testID={`goal-kind-${kind}`}
            label={label}
            selected={goal.kind === kind}
            onPress={() => dispatch({ type: 'setKind', goalId, kind })}
          />
        ))}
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
      <TextInput
        testID="goal-text"
        accessibilityLabel={checklist ? 'Goal title' : 'Goal'}
        placeholder={checklist ? 'Goal' : 'What should this chat get done?'}
        placeholderTextColor={colors.ink3}
        value={goal.text}
        onChangeText={(text) => dispatch({ type: 'setText', goalId, text })}
        multiline
        style={{ ...typography.body, color: colors.ink, textAlignVertical: 'top' }}
      />
      {checklist ? (
        <View style={{ gap: space.xs }}>
          {goal.items.map((item) => (
            <View
              key={item.id}
              style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}
            >
              <Text style={{ color: colors.ink3 }}>○</Text>
              <TextInput
                testID="goal-item"
                accessibilityLabel="Item"
                value={item.text}
                autoFocus={item.text === ''}
                onChangeText={(text) =>
                  dispatch({ type: 'setItem', goalId, itemId: item.id, text })
                }
                style={{ ...typography.body, color: colors.ink, flex: 1 }}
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
            <Text style={{ color: colors.leaf, fontSize: textMin }}>Add item</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}
