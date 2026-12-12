// The list page's one derivation: jobs + search + filter + sort in, the
// sections out. Sequences are read from every live job first, so a filter
// narrows which sequences are shown but never cuts a chain in two.

import type { Job, JobLatestRun } from '@patch/wire/jobs';
import { filterJobs, type JobFilter } from '../../../lib/jobFilter.js';
import { groupJobs, isArchivedJob, isExpiredJob } from '../../../lib/jobGroups.js';
import { groupByUserGroup, type UserGroupBucket } from '../../../lib/jobUserGroups.js';
import { sortJobs, type JobSort } from '../../../lib/jobSort.js';
import { shortSchedule } from '../model/schedule.js';
import {
  buildSequences,
  type Sequence,
  type SequenceSet,
  type SequenceStep,
} from '../model/sequences.js';

/** A row of GET /api/jobs: the job plus the runtime state the server reports beside it. */
export type ListJob = Job & {
  queued?: number;
  inFlight?: number;
  latestRun?: JobLatestRun | null;
};

export interface JobsView {
  groups: UserGroupBucket<ListJob>[];
  sequences: Sequence[];
  broken: { job: ListJob; reason: string }[];
  archived: ListJob[];
  finished: ListJob[];
  /** Jobs that match, before they are split into sections. */
  matched: number;
}

const isLive = (job: Job): boolean => !isArchivedJob(job) && !isExpiredJob(job);

/** What the row's third column says: the skill, or what kind of thing runs instead. */
export function whatRuns(job: Job): string {
  const { action } = job;
  if (action.type === 'script') return 'Script';
  return action.skill ?? 'Prompt';
}

/** Search matches what the row shows, plus the group it sits under. */
function haystack(job: Job, senders: ReadonlyMap<string, string>): string {
  const sender =
    job.trigger.type === 'webhook' && job.trigger.address !== undefined
      ? senders.get(job.trigger.address)
      : undefined;
  return [job.name, job.group ?? '', shortSchedule(job.trigger, undefined, sender), whatRuns(job)]
    .join(' ')
    .toLowerCase();
}

export function sequencesOf(jobs: readonly Job[]): SequenceSet {
  return buildSequences(jobs.filter(isLive));
}

export function buildView(
  jobs: readonly ListJob[],
  set: SequenceSet,
  query: string,
  filter: JobFilter,
  sort: JobSort,
  /** The sender's name for each address, so a search for "todoist" finds its jobs. */
  senders: ReadonlyMap<string, string> = new Map(),
): JobsView {
  const needle = query.trim().toLowerCase();
  const searched = needle ? jobs.filter((j) => haystack(j, senders).includes(needle)) : jobs;
  const matches = sortJobs(filterJobs(searched, filter), sort);
  const kept = new Set(matches.map((j) => j.id));
  const { recurring, oneOff, expired, archived } = groupJobs(matches);

  const loose = [...recurring, ...oneOff].filter(
    (j) => !set.membership.has(j.id) && !set.broken.has(j.id),
  );
  return {
    groups: groupByUserGroup(loose),
    sequences: set.sequences.filter(
      (s) => kept.has(s.head.id) || s.steps.some((st) => kept.has(st.job.id)),
    ),
    broken: [...recurring, ...oneOff].flatMap((job) => {
      const reason = set.broken.get(job.id);
      return reason ? [{ job, reason }] : [];
    }),
    archived,
    finished: expired,
    matched: matches.length,
  };
}

/** How far in each step sits: one level for every branch point above it, none along a straight chain. */
export function indents(steps: readonly SequenceStep[]): Map<string, number> {
  const followers = new Map<string, number>();
  for (const st of steps) followers.set(st.parentId, (followers.get(st.parentId) ?? 0) + 1);
  const indent = new Map<string, number>();
  for (const st of steps) {
    const above = indent.get(st.parentId) ?? 0;
    indent.set(st.job.id, above + ((followers.get(st.parentId) ?? 0) > 1 ? 1 : 0));
  }
  return indent;
}
