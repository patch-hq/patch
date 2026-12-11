// The one working copy of a job, shared by the editor tab and the prompt tab.
// Everything here is derived: the loaded job comes from the jobs query, the
// edits from the draft store, and "dirty" and the problems from the model. A
// change that leaves the draft equal to the job drops the stored edits, so
// there is no separate flag to keep in step.

import { useCallback, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Job, JobTrigger } from '@patch/wire/jobs';
import { useShallow } from 'zustand/react/shallow';
import { api } from '../../../api/rest.js';
import { useChatStore } from '../../../stores/chatStore.js';
import { useJobDraftStore } from '../../../stores/jobDraftStore.js';
import { usePreferencesStore } from '../../../stores/preferencesStore.js';
import { NEW_JOB_ID, draftFromJob, isDirty, newDraft, type JobDraft } from '../model/draft.js';
import { validateDraft, type Problems } from '../model/validate.js';
import type { Edit } from './Field.js';
import { mostRecentPair } from './pickers.js';

export type JobDraftState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  /** The job was deleted or never existed. */
  | { status: 'missing'; discard(): void }
  | {
      status: 'ready';
      draft: JobDraft;
      jobs: readonly Job[];
      dirty: boolean;
      problems: Problems;
      update: Edit;
    };

/** A morning cron in the account's zone; absent means UTC on the wire. */
export function defaultCron(zone: string): JobTrigger {
  return {
    type: 'cron',
    expression: '0 9 * * *',
    ...(zone !== '' && zone !== 'UTC' ? { timezone: zone } : {}),
  };
}

/** A blank job, in the folder last worked in. */
function blankDraft(zone: string, pair: { hostId: string; folder: string } | null): JobDraft {
  return newDraft({
    trigger: defaultCron(zone),
    action: { type: 'spawn', hostId: pair?.hostId ?? '', folder: pair?.folder ?? '', prompt: '' },
  });
}

export function useJobDraft(jobId: string): JobDraftState {
  const isNew = jobId === NEW_JOB_ID;
  const { data, isLoading, error } = useQuery({
    queryKey: ['jobs'],
    queryFn: () => api.listJobs() as Promise<{ jobs: Job[] }>,
  });
  const stored = useJobDraftStore((s) => s.drafts[jobId]);
  const zone = usePreferencesStore((s) => s.preferences.timezone);
  const pair = useChatStore(
    useShallow((s) => (isNew ? mostRecentPair(Object.values(s.chats)) : null)),
  );
  const jobs = data?.jobs;
  const base = isNew ? null : (jobs?.find((j) => j.id === jobId) ?? null);

  const fresh = useMemo(
    () => (isNew ? blankDraft(zone, pair) : base ? draftFromJob(base) : null),
    [isNew, zone, pair, base],
  );
  const draft = useMemo(
    () => (fresh ? { ...fresh, ...stored, base } : null),
    [fresh, stored, base],
  );

  const update = useCallback(
    (change: (draft: JobDraft) => JobDraft) => {
      if (!fresh) return;
      // Read the store, not the render's draft: two changes in one event must both land.
      const store = useJobDraftStore.getState();
      const next = change({ ...fresh, ...store.drafts[jobId], base });
      if (isDirty(next, fresh)) store.set(jobId, next);
      else store.clear(jobId);
    },
    [fresh, base, jobId],
  );

  const problems = useMemo(() => (draft && jobs ? validateDraft(draft, jobs) : {}), [draft, jobs]);

  if (error && !jobs) return { status: 'error', message: error.message };
  if (isLoading || !jobs) return { status: 'loading' };
  if (!draft || !fresh) {
    return { status: 'missing', discard: () => useJobDraftStore.getState().clear(jobId) };
  }
  return { status: 'ready', draft, jobs, dirty: isDirty(draft, fresh), problems, update };
}
