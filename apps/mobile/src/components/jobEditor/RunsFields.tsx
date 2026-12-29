// "If already running": start another, queue (or skip, for a scheduled job with a check), or put
// every run into the same chat, with the limits that start the chat afresh.

import React from 'react';
import { Text, View } from 'react-native';
import {
  appendSettings,
  queueSettings,
  runningMode,
  runningOptions,
  setAgeMinutes,
  setAtATime,
  setIdleMinutes,
  setQueueKey,
  setRunningMode,
  setRuns,
  setWhenFinished,
  type RunningMode,
} from '@patch/client';
import { space, typography, useTheme } from '../../lib/theme';
import { ToggleSwitch } from '../settings/ui';
import { Seg } from '../webhooks/Seg';
import { Field, Group, Input, NumberInput } from './fields';
import { useForm } from './formContext';
import { InsertValueButton } from './InsertValue';

function Inline({
  before,
  after,
  children,
}: {
  before?: string;
  after?: string;
  children: React.ReactNode;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.md,
        marginVertical: space.md,
      }}
    >
      {before ? <Text style={{ ...typography.body, color: colors.ink2 }}>{before}</Text> : null}
      {children}
      {after ? <Text style={{ ...typography.body, color: colors.ink2 }}>{after}</Text> : null}
    </View>
  );
}

function Queue(): React.ReactElement | null {
  const { draft, update } = useForm();
  const q = queueSettings(draft);
  if (q === null) return null;
  // A job that skips a fire still running has no value to be "for each" of.
  const skips = runningOptions(draft).some((o) => o.id === 'queue' && o.label === 'Skip');
  return (
    <>
      <Inline before="Run" after="at a time">
        <NumberInput
          value={q.atATime}
          testID="job-at-a-time"
          onChange={(n) => {
            if (n !== null) update((d) => setAtATime(d, n));
          }}
        />
      </Inline>
      {skips ? null : (
        <Field label="for each" field={['queueKey', 'concurrency']}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
            <Input
              value={q.key}
              onChangeText={(v) => update((d) => setQueueKey(d, v))}
              autoCapitalize="none"
              autoCorrect={false}
              testID="job-queue-key"
              style={{ flex: 1 }}
            />
            <InsertValueButton
              testID="job-queue-key-insert"
              text={q.key}
              onChange={(v) => update((d) => setQueueKey(d, v))}
            />
          </View>
        </Field>
      )}
    </>
  );
}

function SameChat(): React.ReactElement | null {
  const colors = useTheme();
  const { draft, update } = useForm();
  const s = appendSettings(draft);
  if (s === null) return null;
  return (
    <View>
      <Text style={{ ...typography.meta, color: colors.ink3, marginTop: space.md }}>
        New chat after
      </Text>
      <Inline after="minutes idle">
        <NumberInput
          value={s.idleMinutes}
          testID="job-idle"
          onChange={(n) => update((d) => setIdleMinutes(d, n))}
        />
      </Inline>
      <Inline after="minutes old">
        <NumberInput
          value={s.ageMinutes}
          testID="job-age"
          onChange={(n) => update((d) => setAgeMinutes(d, n))}
        />
      </Inline>
      <Inline after="runs">
        <NumberInput
          value={s.runs}
          testID="job-runs-limit"
          onChange={(n) => update((d) => setRuns(d, n))}
        />
      </Inline>
      <Inline after="its work is finished">
        <ToggleSwitch
          label="its work is finished"
          value={s.whenFinished}
          testID="job-when-finished"
          onChange={(v) => update((d) => setWhenFinished(d, v))}
        />
      </Inline>
    </View>
  );
}

export function RunsFields(): React.ReactElement {
  const { draft, update } = useForm();
  return (
    <>
      <Group>Runs</Group>
      <Field label="If already running" field={['queueing']}>
        <Seg<RunningMode>
          testID="job-running"
          value={runningMode(draft)}
          options={runningOptions(draft).map((o) => ({ id: o.id, label: o.label }))}
          onChange={(m) => update((d) => setRunningMode(d, m))}
        />
        <Queue />
        <SameChat />
      </Field>
    </>
  );
}
