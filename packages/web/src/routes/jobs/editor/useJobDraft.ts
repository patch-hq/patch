// The one working copy of a job, shared by the editor tab and the prompt tab.
// Everything here is derived: the loaded job comes from the jobs query, the
// edits from the draft store, and "dirty" and the problems from the model. A
// change that leaves the draft equal to the job drops the stored edits, so
// there is no separate flag to keep in step.

import { useJobs } from '../../../lib/jobs.js';
import { useQueryView } from '../../../lib/useQueryView.js';
import type { LoadView } from '@patch/client';
import { useCallback, useMemo } from 'react';
import type { Job, WebhookLast } from '@patch/wire/jobs';
import { useShallow } from 'zustand/react/shallow';
import {
  type FormContext,
  type JobDraft,
  blankDraft,
  NEW_JOB_ID,
  type Problems,
  draftFromJob,
  isDirty,
  useChatStore,
  usePreference,
  validateDraft,
} from '@patch/client';
import { useJobDraftStore } from '../../../stores/jobDraftStore.js';
import type { Edit } from './Field.js';
import { mostRecentPair } from '../../../lib/hostFolders.js';
import { useWebhookLast } from './useWebhookLast.js';

export type JobDraftState =
  | { status: 'loading'; view: LoadView; message: string; retry(): void }
  /** The job was deleted or never existed. */
  | { status: 'missing'; discard(): void }
  | {
      status: 'ready';
      draft: JobDraft;
      jobs: readonly Job[];
      dirty: boolean;
      problems: Problems;
      update: Edit;
      /** The account's zone and where a new check goes, for the shared form functions. */
      ctx: FormContext;
      /** The last request the job's webhook received, for samples and name checks. */
      last: WebhookLast | undefined;
    };

export function useJobDraft(jobId: string): JobDraftState {
  const isNew = jobId === NEW_JOB_ID;
  const read = useJobs<Job>();
  const { data, error } = read;
  const { view, retry } = useQueryView(read, read.retry);
  const stored = useJobDraftStore((s) => s.drafts[jobId]);
  const zone = usePreference((p) => p.timezone);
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

  const last = useWebhookLast(draft?.trigger.type === 'webhook' ? base?.id : undefined);
  const chatId = draft?.action.type === 'message' ? draft.action.chatId : '';
  const recipient = useChatStore((s) => s.chats[chatId]);
  const ctx = useMemo<FormContext>(
    () => ({
      zone,
      ...(recipient ? { where: { hostId: recipient.hostId, folder: recipient.folder } } : {}),
    }),
    [zone, recipient],
  );
  const problems = useMemo(
    () => (draft && jobs ? validateDraft(draft, jobs, { ...ctx, ...(last ? { last } : {}) }) : {}),
    [draft, jobs, ctx, last],
  );

  if (!jobs) return { status: 'loading', view, message: error?.message ?? '', retry };
  if (!draft || !fresh) {
    return { status: 'missing', discard: () => useJobDraftStore.getState().clear(jobId) };
  }
  return {
    status: 'ready',
    draft,
    jobs,
    dirty: isDirty(draft, fresh),
    problems,
    update,
    ctx,
    last,
  };
}
