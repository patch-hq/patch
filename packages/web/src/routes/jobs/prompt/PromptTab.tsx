import type { JSX } from 'react';

/** Placeholder: the editor agent replaces this with the full-height prompt editor. */
export function PromptTab({ jobId }: { jobId: string }): JSX.Element {
  return (
    <div data-testid="job-prompt-tab" data-job={jobId}>
      Prompt
    </div>
  );
}
