import { useEffect, type JSX } from 'react';
import { lockableAccounts } from '@patch/wire';
import { loadModels, useModelCatalog } from '../../../lib/models.js';
import { usePreferencesStore } from '../../../stores/preferencesStore.js';
import { Field } from './Field.js';

interface Props {
  hostId: string;
  value: string;
  onChange(next: string): void;
  error?: string | undefined;
}

/** The chosen host's live model catalogue; `Job default` stores no model so every fire takes the account's. */
export function ModelField({ hostId, value, onChange, error }: Props): JSX.Element {
  const jobDefaultModel = usePreferencesStore((s) => s.preferences.jobDefaultModel);
  const catalog = useModelCatalog();
  useEffect(() => {
    if (hostId !== '') void loadModels(hostId);
  }, [hostId]);
  const known = catalog.models.some((m) => m.id === value);
  const models =
    value && !known ? [{ id: value, label: value }, ...catalog.models] : catalog.models;
  const defaultLabel =
    catalog.models.find((m) => m.id === jobDefaultModel)?.label ?? jobDefaultModel;
  return (
    <Field
      label="Model"
      error={
        error ?? (catalog.status === 'error' ? (catalog.error ?? 'Models unavailable') : undefined)
      }
    >
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        data-testid="job-spawn-model"
      >
        <option value="">{`Job default (${defaultLabel})`}</option>
        {models.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}
          </option>
        ))}
      </select>
    </Field>
  );
}

/** The account the job's chat is locked to: a spent account is waited on, not walked past. */
export function AccountField({
  hostId,
  model,
  value,
  onChange,
}: {
  hostId: string;
  model: string;
  value: string;
  onChange(next: string): void;
}): JSX.Element | null {
  const shared = usePreferencesStore((s) => s.shared?.secrets);
  const accounts = lockableAccounts(shared, model, hostId);
  const held = value === '' || accounts.some((a) => a.id === value);
  const options = !held ? [{ id: value, label: `${value} (not held)` }, ...accounts] : accounts;
  if (accounts.length < 2 && held) return null;
  return (
    <Field label="Account">
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        data-testid="job-spawn-account"
      >
        <option value="">Automatic</option>
        {options.map((a) => (
          <option key={a.id} value={a.id}>
            {a.label}
          </option>
        ))}
      </select>
    </Field>
  );
}
