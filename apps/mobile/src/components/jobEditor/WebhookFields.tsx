import React from 'react';
import { Text } from 'react-native';
import { blankAddress, checkedWords, withSecret, withSender } from '@patch/client';
import {
  WEBHOOK_PRESETS,
  webhookPreset,
  type JobTrigger,
  type WebhookAddressView,
} from '@patch/wire/jobs';
import { OptionPicker } from '../OptionPicker';
import { typography, useTheme } from '../../lib/theme';
import { Field, Input, Pills, type SectionProps } from './fields';

export interface WebhookChoices {
  addresses: readonly WebhookAddressView[];
}

const jobsWord = (n: number): string => `${n} ${n === 1 ? 'job' : 'jobs'}`;

export function WebhookFields({
  draft,
  update,
  trigger,
  choices,
}: SectionProps & {
  trigger: JobTrigger & { type: 'webhook' };
  choices: WebhookChoices;
}): React.ReactElement | null {
  const colors = useTheme();
  if (trigger.group !== undefined) {
    return (
      <Text style={{ ...typography.meta, color: colors.ink3 }}>
        Listens on a group of webhooks.
      </Text>
    );
  }
  const addressId = trigger.address ?? '';
  const chosen = choices.addresses.find((a) => a.id === addressId);
  const fresh = draft.address;
  const setAddress = (a: NonNullable<typeof fresh>): void => update((d) => ({ ...d, address: a }));
  return (
    <>
      <Field label="Address">
        <OptionPicker
          testID="job-webhook-address"
          selectedId={addressId}
          selectedLabel={
            addressId === ''
              ? 'New address'
              : chosen
                ? `${chosen.name} · ${jobsWord(chosen.jobCount)}`
                : 'Unknown address'
          }
          emptyText="No addresses yet."
          options={[
            { id: '', label: 'New address' },
            ...choices.addresses.map((a) => ({
              id: a.id,
              label: `${a.name} · ${jobsWord(a.jobCount)}`,
            })),
          ]}
          onSelect={(id) =>
            update((d) => ({
              ...d,
              trigger: { ...trigger, address: id },
              address: id === '' ? blankAddress() : null,
            }))
          }
        />
      </Field>
      {addressId === '' && fresh ? (
        <>
          <Field label="Name this address">
            <Input
              value={fresh.name}
              onChangeText={(v) => setAddress({ ...fresh, name: v })}
              placeholder="e.g. Todoist, or GitHub · patch"
              testID="job-address-name"
            />
          </Field>
          <Field label="Sent by">
            <Pills<string>
              value={fresh.preset ?? ''}
              onChange={(v) => setAddress(withSender(fresh, v))}
              options={[
                { value: '', label: 'Any service' },
                ...WEBHOOK_PRESETS.map((p) => ({ value: p.id, label: p.label })),
              ]}
            />
          </Field>
          <Field label="Secret">
            <Input
              value={fresh.secret ?? ''}
              onChangeText={(v) => setAddress(withSecret(fresh, v))}
              autoCapitalize="none"
              testID="job-webhook-secret"
            />
          </Field>
        </>
      ) : chosen ? (
        <Text style={{ ...typography.meta, color: colors.ink3 }} testID="job-address-summary">
          {`Sent by ${webhookPreset(chosen.preset)?.label ?? 'any service'} · ${checkedWords(chosen.check)} · Edit address on the web`}
        </Text>
      ) : null}
    </>
  );
}
