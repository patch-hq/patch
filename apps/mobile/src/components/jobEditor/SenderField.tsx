// Who starts a job that waits for a webhook: the sender, how it is checked, and the filter on what it
// sends. Also the job a "follows" job follows, which has no button of its own.

import React from 'react';
import { Text, View } from 'react-native';
import { blankAddress, checkedWords, withSecret, withSender, type JobDraft } from '@patch/client';
import {
  WEBHOOK_PRESETS,
  webhookPreset,
  type JobTrigger,
  type WebhookAddressView,
} from '@patch/wire/jobs';
import { OptionPicker } from '../OptionPicker';
import { space, typography, useTheme } from '../../lib/theme';
import { Field, Input, SwitchRow } from './fields';
import { useForm } from './formContext';

const NEW = '';

function Address({
  trigger,
  addresses,
}: {
  trigger: JobTrigger & { type: 'webhook' };
  addresses: readonly WebhookAddressView[];
}): React.ReactElement {
  const colors = useTheme();
  const { draft, update } = useForm();
  const addressId = trigger.address ?? '';
  const chosen = addresses.find((a) => a.id === addressId);
  const fresh = draft.address;
  const setAddress = (a: NonNullable<typeof fresh>): void => update((d) => ({ ...d, address: a }));
  return (
    <>
      <Field label="Sender" field={['address', 'webhook']}>
        <OptionPicker
          block
          testID="job-webhook-address"
          selectedId={addressId}
          selectedLabel={addressId === NEW ? 'New sender' : chosen ? chosen.name : 'Unknown sender'}
          emptyText="No senders yet."
          options={[
            { id: NEW, label: 'New sender' },
            ...addresses.map((a) => ({ id: a.id, label: a.name })),
          ]}
          onSelect={(id) =>
            update((d) => ({
              ...d,
              trigger: { ...trigger, address: id },
              address: id === NEW ? blankAddress() : null,
            }))
          }
        />
        {chosen ? (
          <Text
            style={{ ...typography.meta, color: colors.ink3, marginTop: space.xs }}
            testID="job-address-summary"
          >
            {`${webhookPreset(chosen.preset)?.label ?? 'Any service'} · ${checkedWords(chosen.check)}`}
          </Text>
        ) : null}
      </Field>
      {addressId === NEW && fresh ? (
        <>
          <Field label="Name this sender">
            <Input
              value={fresh.name}
              onChangeText={(v) => setAddress({ ...fresh, name: v })}
              placeholder="Todoist"
              testID="job-address-name"
            />
          </Field>
          <Field label="Sent by">
            <OptionPicker
              block
              testID="job-address-sender"
              selectedId={fresh.preset ?? ''}
              selectedLabel={webhookPreset(fresh.preset)?.label ?? 'Any service'}
              emptyText="No services."
              options={[
                { id: '', label: 'Any service' },
                ...WEBHOOK_PRESETS.map((p) => ({ id: p.id, label: p.label })),
              ]}
              onSelect={(id) => setAddress(withSender(fresh, id))}
            />
          </Field>
          <Field label="Secret">
            <Input
              value={fresh.secret ?? ''}
              onChangeText={(v) => setAddress(withSecret(fresh, v))}
              autoCapitalize="none"
              autoCorrect={false}
              testID="job-webhook-secret"
            />
          </Field>
        </>
      ) : null}
    </>
  );
}

function Follows({ trigger }: { trigger: JobTrigger & { type: 'follows' } }): React.ReactElement {
  const { draft, update, lookups } = useForm();
  const others = lookups.jobs.filter((j) => j.id !== draft.base?.id);
  const named = lookups.jobs.find((j) => j.id === trigger.jobId);
  const setTrigger = (t: JobTrigger): void => update((d) => ({ ...d, trigger: t }));
  return (
    <>
      <Field label="Follows" field="follows">
        <OptionPicker
          block
          testID="job-follows-id"
          selectedId={trigger.jobId}
          selectedLabel={named ? (named.name ?? named.id) : trigger.jobId}
          emptyText="No other jobs."
          searchPlaceholder="Search jobs"
          options={[
            ...(named ? [] : [{ id: trigger.jobId, label: trigger.jobId }]),
            ...others.map((j) => ({ id: j.id, label: j.name ?? j.id })),
          ]}
          onSelect={(id) => setTrigger({ ...trigger, jobId: id })}
        />
      </Field>
      <SwitchRow
        label="Also after failures"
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

/** The filter reads what the trigger carried, which a schedule has nothing of. */
function Filter(): React.ReactElement {
  const { draft, update } = useForm();
  return (
    <Field label="Filter" field="filter">
      <Input
        value={draft.filter}
        onChangeText={(v) => update((d: JobDraft) => ({ ...d, filter: v }))}
        autoCapitalize="none"
        autoCorrect={false}
        multiline
        testID="job-filter"
        style={{ minHeight: 64, textAlignVertical: 'top' }}
      />
    </Field>
  );
}

/** "Sender" (webhook) or "Follows" (a job that follows another), with the filter under either. */
export function SenderField(): React.ReactElement | null {
  const { draft, lookups } = useForm();
  const { trigger } = draft;
  if (trigger.type === 'follows') {
    return (
      <>
        <Follows trigger={trigger} />
        <Filter />
      </>
    );
  }
  if (trigger.type !== 'webhook') return null;
  if (trigger.group !== undefined) {
    return (
      <View style={{ marginBottom: space.lg }}>
        <Text style={{ ...typography.meta }}>Listens on a group of webhooks.</Text>
      </View>
    );
  }
  return (
    <>
      <Address trigger={trigger} addresses={lookups.addresses} />
      <Filter />
    </>
  );
}
