// Settings → Jobs (spec/08 § Autonomy prompt): the default model and the one
// autonomy prompt every job's first user-turn is prefaced with. Account-wide:
// the dispatcher that reads them runs on the server.

import type { JSX } from 'react';
import { errorCopy } from '@patch/wire';
import { usePreferencesStore } from '../../stores/preferencesStore.js';
import { useUiStore } from '../../stores/uiStore.js';
import { Group, Row, SettingsPage } from './ui.js';
import { PromptLink } from './PromptLink.js';
import { useModelOptions } from './modelOptions.js';

export function JobsPage(): JSX.Element {
  return (
    <SettingsPage title="Jobs" intro="Defaults every job starts from." testid="settings-jobs-page">
      <Group label="Defaults for all jobs" testid="job-defaults-group">
        <JobDefaultModelRow />
        <AgentDefaultModelRow />
        <PromptLink id="job.autonomy" title="Autonomy prompt" />
      </Group>
    </SettingsPage>
  );
}

/** The model a job's chat runs on unless the job's own editor picks one. */
function JobDefaultModelRow(): JSX.Element {
  const value = usePreferencesStore((s) => s.preferences.jobDefaultModel);
  const loaded = usePreferencesStore((s) => s.loaded);
  const update = usePreferencesStore((s) => s.update);
  const pushError = useUiStore((s) => s.pushError);
  const { options, problem } = useModelOptions(value);
  return (
    <Row
      title="Default model for jobs"
      sub={
        problem ? (
          <span
            data-testid={
              problem.kind === 'no-host' ? 'job-default-model-no-host' : 'job-default-model-error'
            }
          >
            {problem.text}
          </span>
        ) : undefined
      }
    >
      <select
        id="job-default-model"
        aria-label="Default model for jobs"
        value={value}
        disabled={!loaded}
        data-testid="job-default-model"
        onChange={(e) => {
          void update({ jobDefaultModel: e.target.value }).catch((err: Error) =>
            pushError(errorCopy.title('settingsNotSaved'), { detail: err }),
          );
        }}
      >
        {options.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}
          </option>
        ))}
      </select>
    </Row>
  );
}

/** The model a spawned agent runs on unless its call names one. */
function AgentDefaultModelRow(): JSX.Element {
  const value = usePreferencesStore((s) => s.preferences.agentDefaultModel);
  const loaded = usePreferencesStore((s) => s.loaded);
  const update = usePreferencesStore((s) => s.update);
  const pushError = useUiStore((s) => s.pushError);
  const { options, problem } = useModelOptions(value);
  return (
    <Row
      title="Default model for agents"
      sub={
        problem ? (
          <span
            data-testid={
              problem.kind === 'no-host'
                ? 'agent-default-model-no-host'
                : 'agent-default-model-error'
            }
          >
            {problem.text}
          </span>
        ) : undefined
      }
    >
      <select
        id="agent-default-model"
        aria-label="Default model for agents"
        value={value}
        disabled={!loaded}
        data-testid="agent-default-model"
        onChange={(e) => {
          void update({ agentDefaultModel: e.target.value }).catch((err: Error) =>
            pushError(errorCopy.title('settingsNotSaved'), { detail: err }),
          );
        }}
      >
        {options.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}
          </option>
        ))}
      </select>
    </Row>
  );
}
