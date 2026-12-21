// What the editor's pinned bar does with a draft: save it, fire it once, or
// delete the job. All three go through the wire body the model builds, so the
// editor never decides what is sent.

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { errorCopy } from '@patch/wire';
import { api } from '../../../api/rest.js';
import { useJobDraftStore } from '../../../stores/jobDraftStore.js';
import { useLayoutStore } from '../../../stores/layoutStore.js';
import { useUiStore } from '../../../stores/uiStore.js';
import { describeApiError } from './describeApiError.js';
import { toBody, type JobDraft } from '@patch/client';
import { jobsCopy } from '@patch/client';
import { saveJobChange } from '../../../lib/jobs.js';

export function useSaveJob(tabId: string, draft: JobDraft, dirty: boolean) {
  const qc = useQueryClient();
  const pushError = useUiStore((s) => s.pushError);
  const jobId = draft.base?.id ?? 'new';

  const save = useMutation({
    mutationFn: () => saveJobChange(draft),
    onSuccess: (savedId) => {
      useJobDraftStore.getState().clear(jobId);
      void qc.invalidateQueries({ queryKey: ['addresses'] });
      void qc.invalidateQueries({ queryKey: ['job', savedId] });
      void qc.invalidateQueries({ queryKey: ['job-webhooks'] });
      if (jobId === 'new')
        useLayoutStore.getState().promote(tabId, { kind: 'job', jobId: savedId });
    },
    onError: (e) =>
      pushError(errorCopy.failed(jobId === 'new' ? 'create' : 'update'), {
        detail: describeApiError(e),
      }),
  });

  // Unsaved edits fire as the draft; a clean job fires as saved.
  const test = useMutation({
    mutationFn: () => {
      const out = toBody(draft);
      if (out.kind === 'create') throw new Error('Save the job before a test run');
      return api.runJob(out.id, dirty ? out.body : undefined);
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['job-runs', jobId] }),
    onError: (e) => pushError(errorCopy.failed('run'), { detail: describeApiError(e) }),
  });

  const remove = useMutation({
    mutationFn: () => api.deleteJob(jobId),
    onSuccess: () => {
      useJobDraftStore.getState().clear(jobId);
      void jobsCopy().refresh();
      void qc.invalidateQueries({ queryKey: ['addresses'] });
      void useLayoutStore
        .getState()
        .closeWhere(
          (r) =>
            (r.kind === 'job' || r.kind === 'jobRuns' || r.kind === 'jobPrompt') &&
            r.jobId === jobId,
        );
    },
    onError: (e) => pushError(errorCopy.failed('delete'), { detail: describeApiError(e) }),
  });

  return { save, test, remove };
}
