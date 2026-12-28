import type { JSX } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { JobListEntry } from '@patch/wire/jobs';
import { errorCopy } from '@patch/wire';
import { api } from '../../../api/rest.js';
import { OpenableButton } from '../../../components/OpenableLink.js';
import { Toggle } from '../../../components/Toggle.js';
import { useUiStore } from '../../../stores/uiStore.js';
import { describeApiError } from '../editor/describeApiError.js';

export function RunsHeader({ job }: { job: JobListEntry }): JSX.Element {
  const qc = useQueryClient();
  const pushError = useUiStore((s) => s.pushError);
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => (enabled ? api.enableJob(job.id) : api.disableJob(job.id)),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['jobs'] }),
    onError: (e) => pushError(errorCopy.failed('update'), { detail: e as Error }),
  });
  const run = useMutation({
    mutationFn: () => api.runJob(job.id),
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: ['job-queue', job.id] }),
        qc.invalidateQueries({ queryKey: ['job-runs', job.id] }),
      ]),
    // The server's own words for a refusal, not only that it was refused.
    onError: (e) => pushError(errorCopy.failed('run'), { detail: describeApiError(e) }),
  });
  return (
    <header className="runs-head">
      <h1>{job.name}</h1>
      <Toggle
        checked={job.enabled}
        label={job.enabled ? 'On' : 'Off'}
        testid="runs-enabled"
        disabled={toggle.isPending}
        onChange={(on) => toggle.mutate(on)}
      />
      <button
        type="button"
        className="btn btn-lg"
        data-testid="runs-run-now"
        disabled={run.isPending}
        onClick={() => run.mutate()}
      >
        {run.isPending ? 'Starting…' : 'Run now'}
      </button>
      {run.isSuccess && !run.isPending ? (
        <span className="runs-started" role="status" data-testid="runs-started">
          Started
        </span>
      ) : null}
      <OpenableButton
        opens={{ kind: 'job', jobId: job.id }}
        className="btn btn-lg"
        data-testid="runs-edit"
      >
        Edit
      </OpenableButton>
    </header>
  );
}
