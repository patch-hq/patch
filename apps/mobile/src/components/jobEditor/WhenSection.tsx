// "When": repeats or one-off, what starts it, and the check that decides whether a start goes ahead.
// Every choice is the shared form's move between shapes, so what was typed survives going back.

import React from 'react';
import { View } from 'react-native';
import {
  checkEveryText,
  choiceOf,
  onceTime,
  setCheckEvery,
  setKind,
  setOnceDate,
  setOnceTime,
  setRun,
  setRunsWhen,
  setStartsFrom,
  showsCheck,
  showsScheduleBox,
  wallOf,
  zoneOrUtc,
} from '@patch/client';
import { space } from '../../lib/theme';
import { Seg } from '../webhooks/Seg';
import { CheckBox } from './CheckBox';
import { DateField } from './DateField';
import { Field, Heading, Input } from './fields';
import { useForm } from './formContext';
import { ScheduleField } from './ScheduleField';
import { SenderField } from './SenderField';
import { Text } from 'react-native';
import { typography, useTheme } from '../../lib/theme';

function OnceTime(): React.ReactElement {
  const { draft, update, ctx } = useForm();
  const at = onceTime(draft, ctx) ?? { date: '', time: '' };
  const today = wallOf(ctx.now ?? Date.now(), zoneOrUtc(ctx.zone)).day;
  return (
    <Field label="Date" field="when">
      <View style={{ flexDirection: 'row', gap: space.md }}>
        <View style={{ flex: 1 }}>
          <DateField
            testID="job-once-date"
            value={at.date}
            empty="Pick a date"
            today={today}
            clearable={false}
            onChange={(date) => update((d) => setOnceDate(d, date, ctx))}
          />
        </View>
        <Input
          value={at.time}
          onChangeText={(v) => update((d) => setOnceTime(d, v, ctx))}
          placeholder="09:00"
          keyboardType="numbers-and-punctuation"
          autoCapitalize="none"
          testID="job-once-time"
          style={{ width: 110 }}
        />
      </View>
    </Field>
  );
}

function OnceCheckEvery(): React.ReactElement {
  const colors = useTheme();
  const { draft, update, ctx } = useForm();
  return (
    <Field label="Check every" field="every">
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
        <Input
          value={checkEveryText(draft)}
          onChangeText={(v) => update((d) => setCheckEvery(d, v, ctx))}
          keyboardType="number-pad"
          testID="job-check-every"
          style={{ width: 72 }}
        />
        <Text style={{ ...typography.body, color: colors.ink }}>minutes</Text>
      </View>
    </Field>
  );
}

export function WhenSection(): React.ReactElement {
  const { draft, update, ctx } = useForm();
  const choice = choiceOf(draft);
  const repeats = choice.kind === 'repeats';
  return (
    <>
      <Heading>When</Heading>
      <Field label="Job">
        <Seg
          testID="job-kind"
          value={choice.kind}
          options={[
            { id: 'repeats', label: 'Repeats' },
            { id: 'oneOff', label: 'One-off' },
          ]}
          onChange={(kind) => update((d) => setKind(d, kind, ctx))}
        />
      </Field>
      {repeats ? (
        <Field label="Starts from">
          <Seg
            testID="job-starts-from"
            value={choice.startsFrom ?? 'schedule'}
            options={[
              { id: 'schedule', label: 'Schedule' },
              { id: 'webhook', label: 'Webhook' },
            ]}
            onChange={(v) => update((d) => setStartsFrom(d, v as 'schedule' | 'webhook', ctx))}
          />
        </Field>
      ) : (
        <Field label="Runs when">
          <Seg
            testID="job-runs-when"
            value={choice.runsWhen ?? 'time'}
            options={[
              { id: 'time', label: 'Set time' },
              { id: 'check', label: 'Check passes' },
              { id: 'webhook', label: 'Webhook' },
            ]}
            onChange={(v) => update((d) => setRunsWhen(d, v as 'time' | 'check' | 'webhook', ctx))}
          />
        </Field>
      )}
      {choice.runsWhen === 'time' ? <OnceTime /> : null}
      {choice.runsWhen === 'check' && !showsScheduleBox(draft) ? <OnceCheckEvery /> : null}
      {showsScheduleBox(draft) ? <ScheduleField /> : null}
      <SenderField />
      {repeats ? (
        <Field label="Run">
          <Seg
            testID="job-run"
            value={choice.run ?? 'always'}
            options={[
              { id: 'always', label: 'Every time' },
              { id: 'check', label: 'Check passes' },
            ]}
            onChange={(v) => update((d) => setRun(d, v, ctx))}
          />
        </Field>
      ) : null}
      {showsCheck(draft) ? <CheckBox /> : null}
    </>
  );
}
