import { usePreferencesStore } from '@patch/client';
import React, { useReducer } from 'react';
import { Pressable, Text, View } from 'react-native';
import { randomUUID } from 'expo-crypto';
import {
  goalEditorFrom,
  goalEditorInput,
  goalEditorIsAdvanced,
  goalEditorProblems,
  goalEditorReduce,
  strictnessFromSetting,
  type GoalSetInput,
  type GoalSetView,
} from '@patch/wire';
import { fonts, radii, space, textMin, typography, useTheme } from '../../lib/theme';
import { GoalCard } from './GoalCard';
import { GoalOptions } from './GoalOptions';

interface FormProps {
  source: GoalSetInput | GoalSetView | null;
  text?: string;
  heading?: boolean;
  confirmLabel: string;
  onConfirm: (goals: GoalSetInput) => void;
  onCancel: () => void;
}

/** The editor with its own state and a Cancel / confirm footer; the sheet and the snooze step both wrap it. */
export function GoalEditorForm(props: FormProps): React.ReactElement {
  const colors = useTheme();
  const stringency = usePreferencesStore((s) =>
    s.loaded ? s.preferences.goalStringency : undefined,
  );
  if (stringency === undefined)
    return <Text style={{ color: colors.ink3, fontSize: textMin }}>Settings have not loaded</Text>;
  return <LoadedForm {...props} strictness={strictnessFromSetting(stringency)} />;
}

function LoadedForm({
  source,
  text,
  heading,
  confirmLabel,
  onConfirm,
  onCancel,
  strictness,
}: FormProps & { strictness: ReturnType<typeof strictnessFromSetting> }): React.ReactElement {
  const colors = useTheme();
  const [state, dispatch] = useReducer(goalEditorReduce, undefined, () =>
    goalEditorFrom(source, {
      id: randomUUID(),
      strictness,
      ...(text !== undefined ? { text } : {}),
    }),
  );
  const problems = goalEditorProblems(state);
  const advanced = goalEditorIsAdvanced(state);
  return (
    <View style={{ gap: space.md }}>
      {heading ? (
        <Text style={{ ...typography.title, color: colors.ink }}>
          {advanced ? 'Goals' : 'Goal'}
        </Text>
      ) : null}
      {state.goals.map((goal, i) => (
        <GoalCard
          key={goal.id}
          goal={goal}
          number={advanced ? i + 1 : null}
          removable={state.goals.length > 1}
          dispatch={dispatch}
        />
      ))}
      <Pressable
        testID="goal-add"
        accessibilityRole="button"
        onPress={() => dispatch({ type: 'addGoal', id: randomUUID() })}
      >
        <Text style={{ color: colors.leaf, fontSize: textMin, fontFamily: fonts.bodyMedium }}>
          + Add goal
        </Text>
      </Pressable>
      <GoalOptions state={state} dispatch={dispatch} />
      <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: space.md }}>
        <Pressable testID="goal-cancel" accessibilityRole="button" onPress={onCancel}>
          <Text style={{ ...typography.label, color: colors.ink2, padding: space.md }}>Cancel</Text>
        </Pressable>
        <Pressable
          testID="goal-confirm"
          accessibilityRole="button"
          accessibilityState={{ disabled: problems.length > 0 }}
          disabled={problems.length > 0}
          onPress={() => onConfirm(goalEditorInput(state))}
          style={{
            paddingHorizontal: space.lg,
            paddingVertical: space.md,
            borderRadius: radii.md,
            backgroundColor: colors.ink,
            opacity: problems.length > 0 ? 0.4 : 1,
          }}
        >
          <Text style={{ ...typography.label, color: colors.paperRaised }}>{confirmLabel}</Text>
        </Pressable>
      </View>
    </View>
  );
}
