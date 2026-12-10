import type { JSX } from 'react';
import { JobEditorRoute } from '../../JobEditorRoute.js';

/** Shell for the job editor tab (`jobId` may be 'new'). The editor agent replaces the body and deletes JobEditorRoute. */
export function JobEditorTab({ jobId }: { jobId: string }): JSX.Element {
  return <JobEditorRoute jobId={jobId} />;
}
