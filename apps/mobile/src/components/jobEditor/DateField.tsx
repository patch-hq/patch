// A day chosen from a month grid drawn here: the phone has no date control that needs no native
// module, and the form's dates are plain `YYYY-MM-DD`.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { Calendar, ChevronLeft, ChevronRight } from 'lucide-react-native';
import { dayLabel, dayString, monthGrid, monthName, stepMonth } from '../../lib/jobForm';
import { fonts, radii, space, typography, useTheme } from '../../lib/theme';
import { Sheet } from '../ui/Sheet';
import { SheetActions, SheetButton } from '../ui/SheetActions';
import { SheetHeader } from '../ui/SheetHeader';

const HEADINGS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function CalendarSheet({
  value,
  today,
  onPick,
  onClear,
  onClose,
  testID,
}: {
  value: string;
  today: string;
  onPick: (date: string) => void;
  onClear: (() => void) | null;
  onClose: () => void;
  testID: string;
}): React.ReactElement {
  const colors = useTheme();
  const start = /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : today;
  const [shown, setShown] = React.useState({
    year: Number(start.slice(0, 4)),
    month: Number(start.slice(5, 7)),
  });
  const weeks = monthGrid(shown.year, shown.month);
  const step = (by: 1 | -1): void => setShown((s) => stepMonth(s.year, s.month, by));
  return (
    <Sheet testID={`${testID}-sheet`} onClose={onClose}>
      <SheetHeader title={`${monthName(shown.month)} ${shown.year}`} />
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <Pressable
          onPress={() => step(-1)}
          testID={`${testID}-prev`}
          accessibilityLabel="Previous month"
          style={{ padding: space.sm }}
        >
          <ChevronLeft size={22} color={colors.ink} />
        </Pressable>
        <Pressable
          onPress={() => step(1)}
          testID={`${testID}-next`}
          accessibilityLabel="Next month"
          style={{ padding: space.sm }}
        >
          <ChevronRight size={22} color={colors.ink} />
        </Pressable>
      </View>
      <View style={{ flexDirection: 'row' }}>
        {HEADINGS.map((h) => (
          <Text
            key={h}
            style={{ ...typography.meta, color: colors.ink3, flex: 1, textAlign: 'center' }}
          >
            {h}
          </Text>
        ))}
      </View>
      {weeks.map((week, w) => (
        <View key={w} style={{ flexDirection: 'row' }}>
          {week.map((day, i) => {
            if (day === null) return <View key={i} style={{ flex: 1 }} />;
            const date = dayString(shown.year, shown.month, day);
            const on = date === value;
            return (
              <Pressable
                key={i}
                testID={`${testID}-day-${date}`}
                onPress={() => onPick(date)}
                style={{
                  flex: 1,
                  alignItems: 'center',
                  paddingVertical: space.sm + 2,
                  borderRadius: radii.radius,
                  backgroundColor: on ? colors.leaf : 'transparent',
                  borderWidth: date === today && !on ? 1 : 0,
                  borderColor: colors.leaf,
                }}
              >
                <Text
                  style={{
                    ...typography.body,
                    ...(on ? { fontFamily: fonts.bodyBold } : {}),
                    color: on ? colors.onAccent : colors.ink,
                  }}
                >
                  {day}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ))}
      <SheetActions>
        {onClear ? (
          <SheetButton label="No date" onPress={onClear} testID={`${testID}-clear`} />
        ) : null}
        <SheetButton label="Today" onPress={() => onPick(today)} testID={`${testID}-today`} />
      </SheetActions>
    </Sheet>
  );
}

/** A box that reads "Tue 29 December 2026" and opens the month grid. `empty` is what no day reads as. */
export function DateField({
  value,
  empty,
  today,
  onChange,
  testID,
  clearable,
}: {
  value: string;
  empty: string;
  today: string;
  onChange: (date: string) => void;
  testID: string;
  clearable: boolean;
}): React.ReactElement {
  const colors = useTheme();
  const [open, setOpen] = React.useState(false);
  const label = dayLabel(value);
  return (
    <>
      <Pressable
        testID={testID}
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingHorizontal: space.md,
          paddingVertical: space.sm + 2,
          borderRadius: radii.radius,
          borderWidth: 1,
          borderColor: colors.divider,
          backgroundColor: colors.paperRaised,
        }}
      >
        <Text
          numberOfLines={1}
          style={{
            ...typography.body,
            flexShrink: 1,
            color: label === '' ? colors.ink3 : colors.ink,
          }}
        >
          {label === '' ? empty : label}
        </Text>
        <Calendar size={18} color={colors.ink3} />
      </Pressable>
      {open ? (
        <CalendarSheet
          value={value}
          today={today}
          testID={testID}
          onClose={() => setOpen(false)}
          onPick={(d) => {
            setOpen(false);
            onChange(d);
          }}
          onClear={
            clearable && value !== ''
              ? () => {
                  setOpen(false);
                  onChange('');
                }
              : null
          }
        />
      ) : null}
    </>
  );
}
