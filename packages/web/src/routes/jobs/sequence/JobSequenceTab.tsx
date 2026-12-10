import type { JSX } from 'react';

/** Shell for the sequence tab; its owning agent replaces the body. */
export function JobSequenceTab({ headId }: { headId: string }): JSX.Element {
  return <main data-testid="job-sequence-tab" data-head-id={headId} />;
}
