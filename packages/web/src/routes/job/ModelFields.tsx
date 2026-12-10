import { useEffect, type JSX } from 'react';
import { lockableAccounts, permissionModesFor } from '@patch/wire';
import { loadModels, useModelCatalog } from '../../lib/models.js';
import { usePreferencesStore } from '../../stores/preferencesStore.js';
import type { SectionProps } from './jobForm.js';

/** The chosen host's live model catalogue; `Job default` stores no model so every fire takes the account's. */
export function ModelField({ form, setForm }: SectionProps): JSX.Element {
  const jobDefaultModel = usePreferencesStore((s) => s.preferences.jobDefaultModel);
  const modelCatalog = useModelCatalog();
  const modelHostId = form.spawnHostId !== '' ? form.spawnHostId : null;
  useEffect(() => {
    if (modelHostId === null) return;
    void loadModels(modelHostId);
  }, [modelHostId]);
  const ids = modelCatalog.models.map((m) => m.id);
  const value = form.spawnModel;
  const extra = value && !ids.includes(value) ? [{ id: value, label: value }] : [];
  const opts = [...extra, ...modelCatalog.models];
  const defaultModelLabel =
    modelCatalog.models.find((m) => m.id === jobDefaultModel)?.label ?? jobDefaultModel;
  const defaultOptionLabel = `Job default (${defaultModelLabel})`;
  return (
    <label>
      Model
      <select
        value={value}
        onChange={(e) => {
          const model = e.target.value;
          // A mode the new model cannot run is reset to `default` in view,
          // not left to be degraded silently when the job fires.
          setForm((f) => ({
            ...f,
            spawnModel: model,
            spawnPermissionMode:
              model === '' || permissionModesFor(model).includes(f.spawnPermissionMode)
                ? f.spawnPermissionMode
                : 'default',
          }));
        }}
        data-testid="job-spawn-model"
      >
        <option value="">{defaultOptionLabel}</option>
        {opts.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}
          </option>
        ))}
      </select>
      {modelHostId === null ? (
        <p className="field-hint">Pick a folder first. Models are per host.</p>
      ) : modelCatalog.status === 'error' ? (
        <p className="field-hint" data-testid="job-spawn-model-error">
          Couldn’t load this host’s models: {modelCatalog.error ?? 'unknown error'}
        </p>
      ) : null}
    </label>
  );
}

/** The account the job's chat is locked to: a spent account is waited on, not walked past. */
export function AccountField({ form, setForm }: SectionProps): JSX.Element | null {
  const sharedAccounts = usePreferencesStore((s) => s.shared?.secrets);
  const accounts = lockableAccounts(sharedAccounts, form.spawnModel, form.spawnHostId);
  const value = form.spawnAccount;
  const extra =
    value && !accounts.some((a) => a.id === value)
      ? [{ id: value, label: `${value} (not held)` }]
      : [];
  if (accounts.length < 2 && extra.length === 0) return null;
  return (
    <label>
      Start on account
      <select
        value={value}
        onChange={(e) => {
          const next = e.target.value;
          setForm((f) => ({ ...f, spawnAccount: next }));
        }}
        data-testid="job-spawn-account"
      >
        <option value="">By strategy</option>
        {[...extra, ...accounts].map((a) => (
          <option key={a.id} value={a.id}>
            {a.label}
          </option>
        ))}
      </select>
    </label>
  );
}
