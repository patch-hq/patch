import { usePreferencesStore, usePresenceStore, useJobDefaultLabel } from '@patch/client';
import { useRef, useState, type JSX } from 'react';
import { accountChoice, accountRows } from '@patch/wire';
import { formatReset } from '../../../lib/usage.js';
import { ModelPicker } from '../../../components/ModelPicker.js';
import { Field } from './Field.js';
import { Select } from '../../../components/Select.js';

interface Props {
  hostId: string;
  value: string;
  onChange(next: string): void;
  error?: string | undefined;
}

/** The model a job's chat starts on: the New chat list, led by "Job default", which stores no model. */
export function ModelField({ hostId, value, onChange, error }: Props): JSX.Element {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const jobDefault = useJobDefaultLabel(hostId === '' ? null : hostId);
  const pick = (model: string): void => {
    setOpen(false);
    onChange(model);
  };
  return (
    <Field label="Model" error={error} group>
      <ModelPicker
        hostId={hostId === '' ? null : hostId}
        selected={value === '' ? null : value}
        lead={{ label: jobDefault, onPick: () => pick('') }}
        onSelect={pick}
        withholdSpent={false}
        open={open}
        onToggle={() => setOpen(!open)}
        anchorRef={anchorRef}
        testId="job-spawn-model"
        variant="field"
        compact
        disabled={hostId === ''}
      />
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
      <Select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        data-testid="job-spawn-account"
      >
        {options.map((o) => (
          <option key={o.id ?? ''} value={o.id ?? ''}>
            {o.detail ? `${o.label} · ${o.detail}` : o.label}
          </option>
        ))}
      </Select>
    </Field>
  );
}
