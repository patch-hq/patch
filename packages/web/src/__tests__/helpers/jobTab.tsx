import { useState, type JSX } from 'react';
import { openRef } from '../../lib/open.js';
import { focusedTab } from '../../model/select.js';
import { JobEditorRoute } from '../../routes/JobEditorRoute.js';
import { useLayoutStore } from '../../stores/layoutStore.js';

/** The job editor as it mounts in the app: filling a tab the layout holds. */
export function JobTab({ jobId }: { jobId: string }): JSX.Element {
  const [tabId] = useState(() => {
    openRef({ kind: 'job', jobId });
    return focusedTab(useLayoutStore.getState())!.id;
  });
  return <JobEditorRoute jobId={jobId} tabId={tabId} />;
}
