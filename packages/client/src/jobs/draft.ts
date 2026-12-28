// The job editor's working copy. It is the stored Job minus the fields the
// server owns, in the same shapes the wire uses, so there is no second
// representation to translate. `base` keeps the loaded job: whatever the form
// does not show stays on the server untouched because a save only sends what
// changed against it.

import type { Job, JobAction, JobGate, JobTrigger, Queueing, RunWindow } from '@patch/wire/jobs';
import { parseDateRangeFromFilter } from './dateRangeFilter.js';
import { blankAddress, type AddressDraft } from './webhookCheck.js';
import { scheduleUnreadable } from './schedule.js';
import { blankForm, type FormState } from './formState.js';

/** What a follow-up job waits for: the parent's success, or any outcome. */
export type FollowCondition = 'success' | 'any';

export interface JobDates {
  /** ISO 8601, or null for no lower bound. */
  start: string | null;
  stop: string | null;
}

/** Fields a copy of a job carries into create without the editor ever showing them. */
export type JobCarry = Partial<Pick<Job, 'autonomyPrompt'>>;

export interface JobDraft {
  /** The job this draft was loaded from; null for a job that does not exist yet. */
  base: Job | null;
  name: string;
  /** '' is ungrouped. */
  group: string;
  enabled: boolean;
  trigger: JobTrigger;
  /**
   * A webhook job's address while it is being made or edited: the settings of a
   * new address (the trigger names none yet, `address: ''`), or of an existing
   * one opened with Edit address. Null when the job just names an address.
   */
  address: AddressDraft | null;
  /** UI only: what the schedule box holds. '' means untouched; never sent. */
  schedule: { text: string };
  dates: JobDates;
  /** The JSONata remainder once `dates` is lifted out; '' is none. */
  filter: string;
  action: JobAction;
  gate: JobGate | null;
  window: RunWindow | null;
  concurrency: number | null;
  timeoutMinutes: number | null;
  queueing: Queueing | null;
  /** Disable after the first successful fire. */
  oneOff: boolean;
  carry: JobCarry;
  /** What the form remembers between choices (see form.ts). Never sent, never an edit. */
  form: FormState;
}

export const NEW_JOB_ID = 'new';

export function draftFromJob(job: Job): JobDraft {
  const { start, stop, remainder } = parseDateRangeFromFilter(job.filter);
  return {
    base: job,
    name: job.name,
    group: job.group ?? '',
    enabled: job.enabled,
    trigger: job.trigger,
    address: null,
    schedule: { text: '' },
    dates: { start, stop },
    filter: remainder ?? '',
    action: job.action,
    gate: job.gate ?? null,
    window: job.window ?? null,
    concurrency: job.concurrency ?? null,
    timeoutMinutes: job.timeoutMinutes ?? null,
    queueing: job.queueing ?? null,
    oneOff: job.oneOff ?? false,
    carry: {},
    form: blankForm(),
  };
}

export function newDraft(
  init: Partial<Omit<JobDraft, 'base'>> & Pick<JobDraft, 'action'>,
): JobDraft {
  return {
    base: null,
    name: '',
    group: '',
    enabled: true,
    trigger: { type: 'cron', expression: '0 9 * * *' },
    address: null,
    schedule: { text: '' },
    dates: { start: null, stop: null },
    filter: '',
    gate: null,
    window: null,
    concurrency: null,
    timeoutMinutes: null,
    queueing: null,
    oneOff: false,
    carry: {},
    form: blankForm(),
    ...init,
  };
}

/** A new job that starts as a copy of `job`. */
export function duplicateDraft(job: Job): JobDraft {
  return {
    ...draftFromJob(job),
    base: null,
    name: `${job.name} copy`,
    carry: job.autonomyPrompt !== undefined ? { autonomyPrompt: job.autonomyPrompt } : {},
  };
}

/** A new job that runs after `parent`, on the same host and folder, with no instructions yet. */
export function followsDraft(parent: Job, on: FollowCondition = 'success'): JobDraft {
  const { action } = parent;
  const place =
    action.type === 'message'
      ? { hostId: '', folder: '' }
      : { hostId: action.hostId, folder: action.folder };
  return newDraft({
    group: parent.group ?? '',
    trigger: { type: 'follows', jobId: parent.id, on },
    action: { type: 'spawn', ...place, prompt: '' },
  });
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every(
    (k) =>
      k in b && deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
  );
}

/** Unsaved changes. The schedule text is a view of the trigger, not data, unless it is not yet one. */
export function isDirty(draft: JobDraft, fresh?: JobDraft): boolean {
  if (scheduleUnreadable(draft)) return true;
  const from = draft.base ? draftFromJob(draft.base) : fresh;
  if (!from) throw new Error('isDirty: a new job needs the draft it started from');
  const { schedule: _a, form: _f, ...mine } = draft;
  const { schedule: _b, form: _g, ...theirs } = from;
  return !deepEqual(mine, theirs);
}

/** Sentinel group value for the Group picker's "New group…" option. */
export const NEW_GROUP = '__new_group__';

/** The Group picker's options: every distinct group already in use across the jobs, alphabetical. */
export function buildGroupOptions(jobs: readonly { group?: string }[]): string[] {
  const distinct = new Set(jobs.map((j) => j.group).filter((g): g is string => !!g));
  return [...distinct].sort((a, b) => a.localeCompare(b));
}

/** A morning cron in the account's zone; absent means UTC on the wire. */
export function defaultCron(zone: string): JobTrigger {
  return {
    type: 'cron',
    expression: '0 9 * * *',
    ...(zone !== '' && zone !== 'UTC' ? { timezone: zone } : {}),
  };
}

function defaultTrigger(type: JobTrigger['type'], zone: string): JobTrigger {
  switch (type) {
    case 'cron':
      return defaultCron(zone);
    case 'recurrence':
      return {
        type,
        rrule: 'FREQ=WEEKLY;BYDAY=SU;BYHOUR=9;BYMINUTE=0',
        timezone: zone === '' ? 'UTC' : zone,
      };
    case 'webhook':
      return { type, address: '' };
    case 'follows':
      return { type, jobId: '' };
  }
}

/**
 * Switch the draft to another kind of trigger. Going back to the kind the job
 * was loaded with restores that trigger; a new webhook starts on a new address,
 * ready to be named.
 */
export function withTriggerType(draft: JobDraft, type: JobTrigger['type'], zone: string): JobDraft {
  if (draft.trigger.type === type) return draft;
  const stored = draft.base?.trigger;
  return {
    ...draft,
    schedule: { text: '' },
    address: type === 'webhook' && stored?.type !== 'webhook' ? blankAddress() : null,
    trigger: stored?.type === type ? stored : defaultTrigger(type, zone),
  };
}

/** A blank job in the account's zone, placed on `pair` (a host and folder) when there is one. */
export function blankDraft(
  zone: string,
  pair: { hostId: string; folder: string } | null,
): JobDraft {
  return newDraft({
    trigger: defaultCron(zone),
    action: { type: 'spawn', hostId: pair?.hostId ?? '', folder: pair?.folder ?? '', prompt: '' },
  });
}
