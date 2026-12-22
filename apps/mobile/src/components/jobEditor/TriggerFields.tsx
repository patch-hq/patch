import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { scheduleUnreadable, triggerFromText, usePreference, withTriggerType } from '@patch/client';
import type { JobTrigger } from '@patch/wire/jobs';
import {
  describeCron,
  describeRecurrence,
  parseRecurrenceFields,
  type RecurrenceFields,
} from '@patch/wire';
import {
  RECURRENCE_MONTHS,
  RECURRENCE_NTH,
  RECURRENCE_WEEKDAYS,
  formatTimeHHMM,
  parseTimeHHMM,
  recurrenceFieldsToRule,
  toggleRecurrenceDay,
  toggleRecurrenceMonth,
  withRecurrenceFrequency,
} from '../../lib/recurrenceBuilder';
import { fonts, space, textMin, typography, useTheme } from '../../lib/theme';
import { Field, Hint, Input, Pills, SectionTitle, SwitchRow, type SectionProps } from './fields';
import { WebhookFields, type WebhookChoices } from './WebhookFields';

/** A trigger's zone: none stored means UTC, so UTC is written as none. */
const withZone = <T extends JobTrigger & { timezone?: string }>(t: T, zone: string): T => {
  const { timezone: _, ...rest } = t;
  return (zone === 'UTC' ? rest : { ...rest, timezone: zone }) as T;
};

function CronFields({
  draft,
  update,
  trigger,
}: SectionProps & { trigger: JobTrigger & { type: 'cron' } }) {
  const colors = useTheme();
  const [showRaw, setShowRaw] = React.useState(false);
  const zone = trigger.timezone ?? 'UTC';
  const unreadable = scheduleUnreadable(draft);
  const text = draft.schedule.text !== '' ? draft.schedule.text : describeCron(trigger.expression);
  const setTrigger = (t: JobTrigger): void => update((d) => ({ ...d, trigger: t }));
  return (
    <>
      <Field label="Schedule">
        <Input
          value={text}
          placeholder="e.g. every weekday at 9am"
          testID="job-schedule-nl"
          autoCapitalize="none"
          onChangeText={(v) =>
            update((d) => ({
              ...d,
              schedule: { text: v },
              trigger: triggerFromText(v, zone) ?? d.trigger,
            }))
          }
        />
      </Field>
      {/* The expression is stored exactly as typed, in this zone, so DST moves the
          fire time with the user, not past it. */}
      <Field label="Timezone">
        <Input
          value={zone}
          placeholder="Europe/London"
          onChangeText={(v) => setTrigger(withZone(trigger, v))}
          autoCapitalize="none"
          testID="job-cron-timezone"
        />
      </Field>
      <View style={{ marginBottom: space.md }}>
        {unreadable ? (
          <Text style={{ color: colors.waiting, fontSize: textMin }}>
            Couldn’t read “{draft.schedule.text.trim()}” — set the cron directly below.
          </Text>
        ) : (
          <Hint>
            Runs {describeCron(trigger.expression) || trigger.expression} ·{' '}
            <Text testID="job-cron-value">{trigger.expression}</Text> ·{' '}
            <Text testID="job-cron-timezone-value">{zone}</Text>
          </Hint>
        )}
        <Pressable onPress={() => setShowRaw((v) => !v)} style={{ marginTop: space.xs }}>
          <Text style={{ color: colors.leaf, fontSize: textMin, fontFamily: fonts.bodyBold }}>
            {showRaw ? 'hide cron' : 'edit cron directly'}
          </Text>
        </Pressable>
      </View>
      {showRaw || unreadable ? (
        <Field label="Cron expression">
          <Input
            value={trigger.expression}
            onChangeText={(v) => setTrigger({ ...trigger, expression: v })}
            autoCapitalize="none"
            testID="job-cron"
          />
        </Field>
      ) : null}
    </>
  );
}

function RecurrenceFieldsView({
  trigger,
  update,
}: SectionProps & { trigger: JobTrigger & { type: 'recurrence' } }) {
  const [showRaw, setShowRaw] = React.useState(false);
  const [timeText, setTimeText] = React.useState<string | null>(null);
  const fields = parseRecurrenceFields(trigger.rrule);
  const preview = describeRecurrence(trigger.rrule);
  const setTrigger = (t: JobTrigger): void => update((d) => ({ ...d, trigger: t }));
  const setFields = (f: RecurrenceFields): void =>
    setTrigger({ ...trigger, rrule: recurrenceFieldsToRule(f) });
  const raw = showRaw || !fields;
  return (
    <>
      {fields ? (
        <>
          <Field label="Repeats">
            <Pills<RecurrenceFields['freq']>
              testID="job-recurrence-freq"
              value={fields.freq}
              onChange={(v) => setFields(withRecurrenceFrequency(fields, v))}
              options={[
                { value: 'WEEKLY', label: 'Weekly' },
                { value: 'MONTHLY', label: 'Monthly' },
                { value: 'YEARLY', label: 'Yearly' },
              ]}
            />
          </Field>
          {fields.freq !== 'WEEKLY' ? (
            <Field label="Which">
              <Pills<string>
                testID="job-recurrence-nth"
                value={String(fields.setPos)}
                onChange={(v) => setFields({ ...fields, setPos: Number(v) })}
                options={RECURRENCE_NTH.map((o) => ({ ...o }))}
              />
            </Field>
          ) : null}
          <Field label={fields.freq === 'WEEKLY' ? 'Days' : 'Day'}>
            <Pills<string>
              testID="job-recurrence-days"
              value={fields.days[0] ?? ''}
              multi={fields.days}
              onChange={(v) => setFields(toggleRecurrenceDay(fields, v))}
              options={RECURRENCE_WEEKDAYS.map((d) => ({ value: d.code, label: d.label }))}
            />
          </Field>
          {fields.freq !== 'WEEKLY' ? (
            <Field label={fields.freq === 'YEARLY' ? 'Months' : 'Months (all if none)'}>
              <Pills<string>
                testID="job-recurrence-months"
                value=""
                multi={(fields.months ?? []).map(String)}
                onChange={(v) => setFields(toggleRecurrenceMonth(fields, Number(v)))}
                options={RECURRENCE_MONTHS.map((m) => ({ value: String(m.n), label: m.label }))}
              />
            </Field>
          ) : null}
          <Field label="Time (24h)">
            <Input
              value={timeText ?? formatTimeHHMM(fields.hour, fields.minute)}
              placeholder="09:00"
              keyboardType="numbers-and-punctuation"
              onChangeText={(v) => {
                setTimeText(v);
                const t = parseTimeHHMM(v);
                if (t) setFields({ ...fields, ...t });
              }}
              onBlur={() => setTimeText(null)}
              testID="job-recurrence-time"
            />
          </Field>
        </>
      ) : null}
      <Pressable
        onPress={() => setShowRaw((v) => !v)}
        testID="job-recurrence-raw-toggle"
        style={{ marginBottom: space.md }}
      >
        <Hint>{raw ? 'hide RRULE' : 'edit RRULE directly'}</Hint>
      </Pressable>
      {raw ? (
        <Field label="RRULE">
          <Input
            value={trigger.rrule}
            onChangeText={(v) => setTrigger({ ...trigger, rrule: v })}
            autoCapitalize="none"
            testID="job-recurrence-rule"
          />
        </Field>
      ) : null}
      <Field label="Timezone">
        <Input
          value={trigger.timezone}
          placeholder="Europe/London"
          onChangeText={(v) => setTrigger({ ...trigger, timezone: v })}
          autoCapitalize="none"
          testID="job-recurrence-timezone"
        />
      </Field>
      <View style={{ marginBottom: space.md }}>
        <Text
          style={{ ...typography.meta, color: useTheme().ink3 }}
          testID="job-recurrence-preview"
        >
          {preview
            ? `Runs ${preview} · ${trigger.timezone}`
            : `Raw RRULE — couldn’t phrase this one in English`}
        </Text>
      </View>
    </>
  );
}

function FollowsFields({
  trigger,
  update,
}: SectionProps & { trigger: JobTrigger & { type: 'follows' } }) {
  const setTrigger = (t: JobTrigger): void => update((d) => ({ ...d, trigger: t }));
  return (
    <>
      <Field label="Follows job id">
        <Input
          value={trigger.jobId}
          onChangeText={(v) => setTrigger({ ...trigger, jobId: v })}
          autoCapitalize="none"
          testID="job-follows-id"
        />
      </Field>
      <SwitchRow
        label="Also after failures"
        bold
        gap={space.lg}
        value={trigger.on === 'any'}
        onChange={(v) => {
          const { on: _, ...rest } = trigger;
          setTrigger(v ? { ...rest, on: 'any' } : rest);
        }}
        testID="job-follows-any"
      />
    </>
  );
}

const TRIGGER_TYPES: JobTrigger['type'][] = ['cron', 'recurrence', 'webhook', 'follows'];

export function TriggerFields({
  draft,
  update,
  choices,
}: SectionProps & { choices: WebhookChoices }): React.ReactElement {
  const zone = usePreference((p) => p.timezone ?? '');
  const { trigger } = draft;
  return (
    <>
      <SectionTitle>Trigger</SectionTitle>
      <Field label="Trigger type">
        <Pills<JobTrigger['type']>
          testID="job-trigger-type"
          value={trigger.type}
          onChange={(v) => update((d) => withTriggerType(d, v, zone))}
          options={TRIGGER_TYPES.map((value) => ({ value, label: value }))}
        />
      </Field>
      {trigger.type === 'cron' ? (
        <CronFields draft={draft} update={update} trigger={trigger} />
      ) : trigger.type === 'recurrence' ? (
        <RecurrenceFieldsView draft={draft} update={update} trigger={trigger} />
      ) : trigger.type === 'follows' ? (
        <FollowsFields draft={draft} update={update} trigger={trigger} />
      ) : (
        <WebhookFields draft={draft} update={update} trigger={trigger} choices={choices} />
      )}
      {/* The filter reads the trigger's payload, which a schedule has none of. */}
      {trigger.type === 'webhook' || trigger.type === 'follows' ? (
        <Field label="Filter · JSONata on the trigger payload (optional)">
          <Input
            value={draft.filter}
            onChangeText={(v) => update((d) => ({ ...d, filter: v }))}
            autoCapitalize="none"
            multiline
            testID="job-filter"
            style={{ minHeight: 64, textAlignVertical: 'top' }}
          />
        </Field>
      ) : null}
    </>
  );
}
