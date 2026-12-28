// Structured narrowing for the Jobs list (spec/14 § Jobs view, spec/15 § Jobs screen).
//
// A filter: criteria in, list out. It answers what the free-text field cannot
// — "which of these are switched off", "which of these are webhooks" — and
// composes with it by AND. Kept out of the JSX so the rule is one testable
// function, the way job-groups.ts holds the grouping rule.

import { compactModelLabel } from './modelLabel.js';

export type JobStatusFilter = 'all' | 'enabled' | 'disabled';
export type JobTriggerFilter = 'all' | 'schedule' | 'follows' | 'webhook';

/**
 * 'all', a model id, or `UNSET_MODEL` — the jobs whose action stores no model
 * and so takes the host's last-used one at each fire. Jobs whose action has no
 * model at all (command, message) match only 'all'.
 */
export type JobModelFilter = string;
export const ALL_MODELS = 'all';
export const UNSET_MODEL = '__unset__';

export interface JobFilter {
  status: JobStatusFilter;
  trigger: JobTriggerFilter;
  model: JobModelFilter;
}

/** The status control's options, in the order it offers them. */
export const JOB_STATUS_FILTERS: ReadonlyArray<{ value: JobStatusFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'enabled', label: 'Enabled' },
  { value: 'disabled', label: 'Disabled' },
];

/** The trigger-type control's options, in the order it offers them. */
export const JOB_TRIGGER_FILTERS: ReadonlyArray<{ value: JobTriggerFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'schedule', label: 'Schedule' },
  { value: 'follows', label: 'Step' },
  { value: 'webhook', label: 'Webhook' },
];

/** Narrows nothing. */
export const NO_JOB_FILTER: JobFilter = { status: 'all', trigger: 'all', model: ALL_MODELS };

/** The only fields the filter looks at — anything Job-shaped will do. */
export interface FilterableJob {
  enabled: boolean;
  trigger?: { type?: string | undefined } | undefined;
  action?: { type?: string | undefined; model?: string | undefined } | undefined;
}

/** How many axes the filter is narrowing on. */
export function activeJobFilters(filter: JobFilter): number {
  return [
    filter.status !== NO_JOB_FILTER.status,
    filter.trigger !== NO_JOB_FILTER.trigger,
    filter.model !== NO_JOB_FILTER.model,
  ].filter(Boolean).length;
}

/** Action types whose chat runs on a model (spec/08 § Action). */
function carriesModel(job: FilterableJob): boolean {
  return job.action?.type === 'spawn' || job.action?.type === 'ensure';
}

/**
 * The model control's options after "all": every pinned model, "no model set" when
 * some job has none, and the current choice even once no job carries it.
 */
export function jobModelOptions(
  jobs: readonly FilterableJob[],
  selected: JobModelFilter,
): Array<{ value: JobModelFilter; label: string }> {
  const running = jobs.filter(carriesModel);
  const ids = new Set(running.map((j) => j.action?.model || UNSET_MODEL));
  if (selected !== ALL_MODELS) ids.add(selected);
  const unset = ids.delete(UNSET_MODEL);
  return [
    ...[...ids].sort().map((id) => ({ value: id, label: compactModelLabel(id) })),
    ...(unset ? [{ value: UNSET_MODEL, label: 'No model set' }] : []),
  ];
}

/** Keep the jobs that satisfy every axis of the filter. */
export function narrowJobs<T extends FilterableJob>(jobs: readonly T[], filter: JobFilter): T[] {
  return jobs.filter(
    (job) =>
      matchesStatus(job, filter.status) &&
      matchesTrigger(job, filter.trigger) &&
      matchesModel(job, filter.model),
  );
}

function matchesStatus(job: FilterableJob, status: JobStatusFilter): boolean {
  if (status === 'all') return true;
  return job.enabled === (status === 'enabled');
}

function matchesTrigger(job: FilterableJob, trigger: JobTriggerFilter): boolean {
  if (trigger === 'all') return true;
  if (trigger === 'schedule')
    return job.trigger?.type === 'cron' || job.trigger?.type === 'recurrence';
  return job.trigger?.type === trigger;
}

function matchesModel(job: FilterableJob, model: JobModelFilter): boolean {
  if (model === ALL_MODELS) return true;
  if (!carriesModel(job)) return false;
  if (model === UNSET_MODEL) return !job.action?.model;
  return job.action?.model === model;
}
