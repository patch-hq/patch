import type { JSX } from 'react';

/** Shell for the runs tab; its owning agent replaces the body. */
export function JobRunsTab({ jobId }: { jobId: string }): JSX.Element {
  return <main data-testid="job-runs-tab" data-job-id={jobId} />;
}
