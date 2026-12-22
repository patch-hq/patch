import {
  usePreferencesStore,
  usePresenceStore,
  usePreference,
  loadModels,
  useModelCatalog,
} from '@patch/client';
import { useEffect, type JSX } from 'react';
import { accountChoice, accountRows } from '@patch/wire';
import { formatReset } from '../../../lib/usage.js';
import { Field } from './Field.js';

interface Props {
  hostId: string;
  value: string;
  onChange(next: string): void;
  error?: string | undefined;
}

/** The chosen host's live model catalogue; `Job default` stores no model so every fire takes the account's. */
export function ModelField({ hostId, value, onChange, error }: Props): JSX.Element {
  const jobDefaultModel = usePreference((p) => p.jobDefaultModel);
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

/** The account the job's chat is pinned to; Automatic walks the order. */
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
  const shared = usePreferencesStore((s) => s.shared);
  const hosts = usePresenceStore((s) => s.hosts);
  const { options, choosable } = accountChoice({
    pinnedId: value,
    ranOnId: null,
    model,
    hostId,
    secrets: shared?.secrets,
    rows: accountRows(hosts, shared),
    now: Date.now(),
    formatAt: formatReset,
  });
  if (!choosable) return null;
  return (
    <Field label="Account">
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        data-testid="job-spawn-account"
      >
        {options.map((o) => (
          <option key={o.id ?? ''} value={o.id ?? ''}>
            {o.detail ? `${o.label} · ${o.detail}` : o.label}
          </option>
        ))}
      </select>
    </Field>
  );
}
