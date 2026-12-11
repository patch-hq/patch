import React, { type Dispatch } from 'react';
import { Text, TextInput, View } from 'react-native';
import {
  GOAL_STRICTNESS_LABELS,
  goalCadenceWithUnit,
  type GoalEditorAction,
  type GoalEditorState,
  type GoalStrictness,
  type ReminderEvery,
} from '@patch/wire';
import { space, textMin, typography, useTheme } from '../../lib/theme';
import { Chip } from './Chip';

const STRICTNESS = Object.keys(GOAL_STRICTNESS_LABELS) as GoalStrictness[];
const UNITS: { unit: ReminderEvery['unit'] | 'off'; label: string }[] = [
  { unit: 'turns', label: 'Turns' },
  { unit: 'minutes', label: 'Minutes' },
];

function Option({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <View style={{ gap: space.xs }}>
      <Text style={{ ...typography.label, color: colors.ink2 }}>{label}</Text>
      {children}
    </View>
  );
}

function Cadence({
  label,
  off,
  testID,
  value,
  onChange,
}: {
  label: string;
  off: string;
  testID: string;
  value: ReminderEvery | null;
  onChange: (next: ReminderEvery | null) => void;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Option label={label}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
        <Chip
          testID={`${testID}-off`}
          label={off}
          selected={value === null}
          onPress={() => onChange(goalCadenceWithUnit(value, 'off'))}
        />
        {UNITS.map(({ unit, label: unitLabel }) => (
          <Chip
            key={unit}
            testID={`${testID}-${unit}`}
            label={unitLabel}
            selected={value?.unit === unit}
            onPress={() => onChange(goalCadenceWithUnit(value, unit))}
          />
        ))}
        {value !== null ? (
          <TextInput
            testID={`${testID}-n`}
            accessibilityLabel={`${label} every`}
            keyboardType="number-pad"
            value={String(value.n)}
            onChangeText={(n) => onChange({ unit: value.unit, n: Number(n) || 1 })}
            style={{ color: colors.ink, fontSize: textMin, minWidth: 40 }}
          />
        ) : null}
      </View>
    </Option>
  );
}

/** The options of the whole set: how it is judged, and the two cadences. */
export function GoalOptions({
  state,
  dispatch,
}: {
  state: GoalEditorState;
  dispatch: Dispatch<GoalEditorAction>;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <View style={{ gap: space.md }}>
      <Option label="Judge">
        <View style={{ flexDirection: 'row', gap: space.sm, flexWrap: 'wrap' }}>
          {STRICTNESS.map((s) => (
            <Chip
              key={s}
              testID={`goal-strictness-${s}`}
              label={GOAL_STRICTNESS_LABELS[s].label}
              selected={state.strictness === s}
              onPress={() => dispatch({ type: 'setStrictness', strictness: s })}
            />
          ))}
        </View>
        <Text testID="goal-strictness-detail" style={{ color: colors.ink3, fontSize: textMin }}>
          {GOAL_STRICTNESS_LABELS[state.strictness].detail}
        </Text>
      </Option>
      <Cadence
        label="Check in"
        off="Off"
        testID="goal-checkin"
        value={state.checkInEvery}
        onChange={(every) => dispatch({ type: 'setCheckIn', every })}
      />
      <Cadence
        label="Remind agent"
        off="Never"
        testID="goal-remind"
        value={state.remindEvery}
        onChange={(every) => dispatch({ type: 'setRemind', every })}
      />
    </View>
  );
}
