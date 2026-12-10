import type { JSX } from 'react';

/** Placeholder: the runs agent replaces this with the job's runs view. */
export function RunsTab({ jobId, run }: { jobId: string; run?: string | undefined }): JSX.Element {
  return (
    <div data-testid="job-runs-tab" data-job={jobId} data-run={run}>
      Runs
    </div>
  );
}
