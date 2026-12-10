import type { JSX } from 'react';

/** Shell for the prompt tab; its owning agent replaces the body. */
export function JobPromptTab({ jobId }: { jobId: string }): JSX.Element {
  return <main data-testid="job-prompt-tab" data-job-id={jobId} />;
}
