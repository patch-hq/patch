// Draft → wire body. An existing job gets a patch holding only what differs
// from `base`, so fields the form does not show (and fields another surface
// changed meanwhile) are never overwritten. A new job gets a full create body.

import type { JobCreateBody, JobPatchBody } from '@patch/wire/jobs';
import {
  buildFilterFromDateRange,
  parseDateRangeFromFilter,
} from '../../../lib/jobDateRangeFilter.js';
import { deepEqual, draftFromJob, type JobDraft } from './draft.js';

export type JobBody =
  | { kind: 'create'; body: JobCreateBody }
  | { kind: 'patch'; id: string; body: JobPatchBody };

/** The stored filter for the draft. Untouched parts keep the stored text byte for byte. */
export function filterOf(draft: JobDraft): string | null {
  const { base } = draft;
  if (base) {
    const stored = parseDateRangeFromFilter(base.filter);
    if (
      deepEqual(draft.dates, { start: stored.start, stop: stored.stop }) &&
      draft.filter === (stored.remainder ?? '')
    ) {
      return base.filter;
    }
  }
  return buildFilterFromDateRange(draft.dates.start, draft.dates.stop, draft.filter || null);
}

export function toBody(draft: JobDraft): JobBody {
  const filter = filterOf(draft);
  const { base } = draft;
  if (!base) {
    return {
      kind: 'create',
      body: {
        name: draft.name,
        enabled: draft.enabled,
        trigger: draft.trigger,
        action: draft.action,
        ...(filter !== null ? { filter } : {}),
        ...(draft.group !== '' ? { group: draft.group } : {}),
        ...(draft.gate ? { gate: draft.gate } : {}),
        ...(draft.window ? { window: draft.window } : {}),
        ...(draft.concurrency !== null ? { concurrency: draft.concurrency } : {}),
        ...(draft.timeoutMinutes !== null ? { timeoutMinutes: draft.timeoutMinutes } : {}),
        ...(draft.queueing ? { queueing: draft.queueing } : {}),
        ...(draft.oneOff ? { oneOff: true } : {}),
        ...(draft.wakeHost ? { wakeHost: true } : {}),
        ...draft.carry,
      },
    };
  }
  const was = draftFromJob(base);
  const body: JobPatchBody = {};
  if (draft.name !== was.name) body.name = draft.name;
  if (draft.enabled !== was.enabled) body.enabled = draft.enabled;
  if (!deepEqual(draft.trigger, was.trigger)) body.trigger = draft.trigger;
  if (filter !== base.filter) body.filter = filter;
  if (!deepEqual(draft.action, was.action)) body.action = draft.action;
  if (draft.group !== was.group) body.group = draft.group;
  if (!deepEqual(draft.gate, was.gate)) body.gate = draft.gate;
  if (!deepEqual(draft.window, was.window)) body.window = draft.window;
  if (draft.concurrency !== was.concurrency) body.concurrency = draft.concurrency;
  if (draft.timeoutMinutes !== was.timeoutMinutes) body.timeoutMinutes = draft.timeoutMinutes;
  if (!deepEqual(draft.queueing, was.queueing)) body.queueing = draft.queueing;
  if (draft.oneOff !== was.oneOff) body.oneOff = draft.oneOff;
  if (draft.wakeHost !== was.wakeHost) body.wakeHost = draft.wakeHost;
  return { kind: 'patch', id: base.id, body };
}
