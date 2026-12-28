// "Active time": the days, the hours, and the first and last day a repeating job may run in.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import {
  WEEKDAYS,
  activeTime,
  setDays,
  setFirstDay,
  setHours,
  setHoursBetween,
  setLastDay,
  toggleWeekday,
  wallOf,
  zoneOrUtc,
} from '@patch/client';
import { radii, space, typography, useTheme } from '../../lib/theme';
import { Seg } from '../webhooks/Seg';
import { DateField } from './DateField';
import { Field, Group, Input } from './fields';
import { useForm } from './formContext';

function Weekdays(): React.ReactElement {
  const colors = useTheme();
  const { draft, update, ctx } = useForm();
  const a = activeTime(draft, ctx.zone);
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginBottom: space.lg }}>
      {WEEKDAYS.map((w) => {
        const on = a.weekdays.includes(w.id);
        return (
          <Pressable
            key={w.id}
            testID={`job-weekday-${w.id}`}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            onPress={() => update((d) => toggleWeekday(d, w.id, ctx.zone))}
            style={{
              paddingHorizontal: space.md,
              paddingVertical: space.sm,
              borderRadius: radii.radius,
              borderWidth: 1,
              borderColor: on ? colors.ink : colors.divider,
              backgroundColor: on ? colors.ink : colors.paperRaised,
            }}
          >
            <Text
              style={{
                ...typography.label,
                color: on ? colors.paper : colors.ink2,
              }}
            >
              {w.short}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function ActiveTimeFields(): React.ReactElement {
  const colors = useTheme();
  const { draft, update, ctx } = useForm();
  const a = activeTime(draft, ctx.zone);
  const today = wallOf(ctx.now ?? Date.now(), zoneOrUtc(a.zone)).day;
  return (
    <>
      <Group>Active time</Group>
      <Field label="Days" field="days">
        <Seg
          testID="job-days"
          value={a.days}
          options={[
            { id: 'every', label: 'Every day' },
            { id: 'some', label: 'Some days' },
          ]}
          onChange={(v) => update((d) => setDays(d, v, ctx.zone))}
        />
      </Field>
      {a.days === 'some' ? <Weekdays /> : null}
      <Field label="Hours" field={['hours', 'window']}>
        <Seg
          testID="job-hours"
          value={a.hours}
          options={[
            { id: 'all', label: 'All day' },
            { id: 'between', label: 'Between' },
          ]}
          onChange={(v) => update((d) => setHours(d, v, ctx.zone))}
        />
        {a.hours === 'between' ? (
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: space.md,
              marginTop: space.md,
            }}
          >
            <Input
              value={a.start}
              onChangeText={(v) => update((d) => setHoursBetween(d, v, a.end, ctx.zone))}
              keyboardType="numbers-and-punctuation"
              autoCapitalize="none"
              testID="job-hours-start"
              style={{ flex: 1 }}
            />
            <Text style={{ ...typography.body, color: colors.ink2 }}>and</Text>
            <Input
              value={a.end}
              onChangeText={(v) => update((d) => setHoursBetween(d, a.start, v, ctx.zone))}
              keyboardType="numbers-and-punctuation"
              autoCapitalize="none"
              testID="job-hours-end"
              style={{ flex: 1 }}
            />
          </View>
        ) : null}
      </Field>
      <Field label="First day" field="dates">
        <DateField
          testID="job-first-day"
          value={a.firstDay}
          empty="Today"
          today={today}
          clearable
          onChange={(date) => update((d) => setFirstDay(d, date, ctx.zone))}
        />
      </Field>
      <Field label="Last day">
        <DateField
          testID="job-last-day"
          value={a.lastDay}
          empty="No end"
          today={today}
          clearable
          onChange={(date) => update((d) => setLastDay(d, date, ctx.zone))}
        />
      </Field>
    </>
  );
}
