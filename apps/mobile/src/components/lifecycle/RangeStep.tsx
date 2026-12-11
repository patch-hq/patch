// Editing a time or count filter (spec/15 ## Lifecycle screens): the table's quick
// picks and a typed From/To for a time; a typed minimum and maximum for a count.
import React from 'react';
import { Text, TextInput, View } from 'react-native';
import { DATE_QUICK_PICKS, type CountRange, type TimeRange } from '@patch/wire';
import { radii, space, typography, useTheme } from '../../lib/theme';
import { Chip } from './SheetParts';

const DAY_MS = 86_400_000;
const pad = (n: number): string => String(n).padStart(2, '0');
const dayText = (ms: number | undefined): string => {
  if (ms === undefined) return '';
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
/** Local midnight of `yyyy-mm-dd`, or the last millisecond of that day for `end`; undefined when it is not a date. */
function parseDay(text: string, end: boolean): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text.trim());
  if (m === null) return undefined;
  const start = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
  return end ? start + DAY_MS - 1 : start;
}

function Field({
  testID,
  label,
  initial,
  placeholder,
  numeric,
  onText,
}: {
  testID: string;
  label: string;
  initial: string;
  placeholder: string;
  numeric?: boolean;
  onText: (text: string) => void;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <View style={{ flex: 1, gap: space.xs }}>
      <Text style={{ ...typography.meta, color: colors.ink3 }}>{label}</Text>
      <TextInput
        testID={testID}
        accessibilityLabel={label}
        defaultValue={initial}
        placeholder={placeholder}
        placeholderTextColor={colors.ink3}
        keyboardType={numeric ? 'number-pad' : 'default'}
        onChangeText={onText}
        style={{
          ...typography.body,
          color: colors.ink,
          paddingVertical: space.sm,
          paddingHorizontal: space.md,
          borderRadius: radii.sm,
          borderWidth: 1,
          borderColor: colors.divider,
        }}
      />
    </View>
  );
}

export function TimeRangeStep({
  value,
  onChange,
}: {
  value: TimeRange | undefined;
  onChange: (r: TimeRange | undefined) => void;
}): React.ReactElement {
  const edge = (side: 'from' | 'to', text: string): void => {
    const ms = parseDay(text, side === 'to');
    const next: TimeRange = { ...value };
    if (text.trim() === '') delete next[side];
    else if (ms === undefined) return;
    else next[side] = ms;
    if (next.from !== undefined && next.to !== undefined && next.from > next.to) return;
    onChange(next.from === undefined && next.to === undefined ? undefined : next);
  };
  // The fields start from the range in force, so a quick pick draws them anew.
  const at = `${value?.from ?? ''}-${value?.to ?? ''}`;
  return (
    <View style={{ gap: space.md }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
        {DATE_QUICK_PICKS.map((p) => (
          <Chip
            key={p.id}
            testID={`pick-${p.id}`}
            label={p.label}
            onPress={() => onChange(p.range(Date.now()))}
          />
        ))}
      </View>
      <View key={at} style={{ flexDirection: 'row', gap: space.md }}>
        <Field
          testID="range-from"
          label="From"
          initial={dayText(value?.from)}
          placeholder="YYYY-MM-DD"
          onText={(t) => edge('from', t)}
        />
        <Field
          testID="range-to"
          label="To"
          initial={dayText(value?.to)}
          placeholder="YYYY-MM-DD"
          onText={(t) => edge('to', t)}
        />
      </View>
    </View>
  );
}

export function CountRangeStep({
  value,
  onChange,
}: {
  value: CountRange | undefined;
  onChange: (r: CountRange | undefined) => void;
}): React.ReactElement {
  const edge = (side: 'min' | 'max', text: string): void => {
    const next: CountRange = { ...value };
    if (text.trim() === '') delete next[side];
    else if (/^\d+$/.test(text.trim())) next[side] = Number(text);
    else return;
    if (next.min !== undefined && next.max !== undefined && next.min > next.max) return;
    onChange(next.min === undefined && next.max === undefined ? undefined : next);
  };
  return (
    <View style={{ flexDirection: 'row', gap: space.md }}>
      <Field
        testID="count-min"
        label="At least"
        initial={value?.min?.toString() ?? ''}
        placeholder="0"
        numeric
        onText={(t) => edge('min', t)}
      />
      <Field
        testID="count-max"
        label="At most"
        initial={value?.max?.toString() ?? ''}
        placeholder="Any"
        numeric
        onText={(t) => edge('max', t)}
      />
    </View>
  );
}
