// What the editor's pinned bar does with a draft: save it, fire it once, or
// delete the job. All three go through the wire body the model builds, so the
// editor never decides what is sent.

import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Job } from '@patch/wire/jobs';
import { errorCopy } from '@patch/wire';
import { api } from '../../../api/rest.js';
import { promoteTab } from '../../../lib/open.js';
import { useJobDraftStore } from '../../../stores/jobDraftStore.js';
import { useLayoutStore } from '../../../stores/layoutStore.js';
import { useUiStore } from '../../../stores/uiStore.js';
import type { JobDraft } from '../model/draft.js';
import { toBody } from '../model/toBody.js';
import { describeApiError } from './describeApiError.js';

type JobList = { jobs: Job[] };

export function useSaveJob(tabId: string, draft: JobDraft, dirty: boolean) {
  const qc = useQueryClient();
  const pushError = useUiStore((s) => s.pushError);
  const jobId = draft.base?.id ?? 'new';

  const save = useMutation({
    mutationFn: async (): Promise<Job> => {
      const out = toBody(draft);
      // An edited address is saved first, so the job saves against the new settings.
      if (out.address) await api.patchAddress(out.address.id, out.address.body);
      return (
        out.kind === 'create' ? await api.createJob(out.body) : await api.patchJob(out.id, out.body)
      ) as Job;
    },
    onSuccess: (job) => {
      // The list is the draft's base: put the saved job in it before the draft goes.
      qc.setQueryData<JobList>(['jobs'], (old) => ({
        jobs: [...(old?.jobs ?? []).filter((j) => j.id !== job.id), job],
      }));
      useJobDraftStore.getState().clear(jobId);
      void qc.invalidateQueries({ queryKey: ['jobs'] });
      void qc.invalidateQueries({ queryKey: ['addresses'] });
      void qc.invalidateQueries({ queryKey: ['job', job.id] });
      void qc.invalidateQueries({ queryKey: ['job-webhooks'] });
      if (jobId === 'new') promoteTab(tabId, { kind: 'job', jobId: job.id });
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
      void qc.invalidateQueries({ queryKey: ['jobs'] });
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
