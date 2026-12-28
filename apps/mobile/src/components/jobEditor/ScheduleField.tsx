// The schedule box (words or a cron expression) and the lines under it: the limits in words, when
// it runs next, and the zone only when it is not the account's.

import React from 'react';
import { Text } from 'react-native';
import { scheduleBoxText, scheduleSummary, setScheduleText } from '@patch/client';
import { typography, useTheme } from '../../lib/theme';
import { Field, Input } from './fields';
import { useForm } from './formContext';

export function ScheduleField(): React.ReactElement {
  const colors = useTheme();
  const { draft, update, ctx } = useForm();
  // Working out the next run can take a while for a schedule that seldom meets its active time, so it
  // is done again only when something it reads has changed, not on every keystroke elsewhere.
  const { trigger, window, dates, base, oneOff, form } = draft;
  const { lines } = React.useMemo(
    () => scheduleSummary(draft, ctx),
    [trigger, window, dates, base, oneOff, form.once, ctx.zone],
  );
  return (
    <Field label="Schedule" field="schedule">
      <Input
        value={scheduleBoxText(draft)}
        onChangeText={(v) => update((d) => setScheduleText(d, v))}
        placeholder="every weekday at 9am"
        autoCapitalize="none"
        autoCorrect={false}
        testID="job-schedule"
      />
      {lines.map((line, i) => (
        <Text
          key={i}
          testID={i === 0 ? 'job-schedule-summary' : undefined}
          style={{ ...typography.meta, color: colors.ink3, marginTop: i === 0 ? 8 : 2 }}
        >
          {line}
        </Text>
      ))}
    </Field>
  );
}
