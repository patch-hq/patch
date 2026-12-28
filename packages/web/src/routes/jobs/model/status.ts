// The one-colour-dot state of a job. State is a dot, never a word; the tooltip
// is where it gets named.

import { RUN_LABEL } from '@patch/client';
import type { Job, JobLatestRun, JobRunStatus } from '@patch/wire/jobs';

export type JobDotState = 'ok' | 'failed' | 'running' | 'held';

export interface JobDot {
  state: JobDotState;
  tooltip: string;
}

/** Outcomes that are something breaking, as opposed to a fire being turned away. */
const FAILED: ReadonlySet<JobRunStatus> = new Set([
  'filter-error',
  'dispatch-error',
  'slot-timeout',
  'chat-error',
  'gate-error',
]);

/** What each outcome is called: the shared form's words, so the list and the run rows agree. */
export const STATUS_LABEL = RUN_LABEL;

const WAITING: Partial<Record<JobRunStatus, string>> = {
  'gate-held': STATUS_LABEL['gate-held'],
  queued: 'Queued behind its concurrency limit',
  buffered: 'Waiting for its chat',
};

type DotJob = Pick<Job, 'enabled' | 'archived' | 'expiredAt'> & { inFlight?: number };

export function jobDot(
  job: DotJob,
  latest: Pick<JobLatestRun, 'status'> | null | undefined,
): JobDot {
  if ((job.inFlight ?? 0) > 0) return { state: 'running', tooltip: 'Running' };
  if (job.archived) return { state: 'held', tooltip: 'Archived' };
  if (job.expiredAt !== undefined) return { state: 'held', tooltip: 'Finished' };
  if (!job.enabled) return { state: 'held', tooltip: 'Off' };
  if (!latest) return { state: 'held', tooltip: 'No runs yet' };
  if (FAILED.has(latest.status))
    return { state: 'failed', tooltip: `Last run: ${STATUS_LABEL[latest.status]}` };
  const waiting = WAITING[latest.status];
  if (waiting !== undefined) return { state: 'held', tooltip: waiting };
  return {
    state: 'ok',
    tooltip: latest.status === 'ok' ? 'Last run succeeded' : 'Last fire was filtered out',
  };
}

/** The dot for one past fire in a job's history, as opposed to the job as a whole. */
export function runDot(status: JobRunStatus): JobDot {
  if (status === 'ok') return { state: 'ok', tooltip: 'Succeeded' };
  if (FAILED.has(status)) return { state: 'failed', tooltip: STATUS_LABEL[status] };
  if (status === 'filter-rejected') return { state: 'held', tooltip: 'Rejected by its filter' };
  return { state: 'held', tooltip: WAITING[status] ?? STATUS_LABEL[status] };
}
