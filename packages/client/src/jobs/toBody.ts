// Draft → wire body. An existing job gets a patch holding only what differs
// from `base`, so fields the form does not show (and fields another surface
// changed meanwhile) are never overwritten. A new job gets a full create body.

import type {
  Job,
  JobCreateBody,
  JobPatchBody,
  JobTriggerInput,
  WebhookAddressPatch,
} from '@patch/wire/jobs';
import { buildFilterFromDateRange, parseDateRangeFromFilter } from './dateRangeFilter.js';
import { deepEqual, draftFromJob, type JobDraft } from './draft.js';

/** Changes to the address the job names, saved before the job so the job sees them. */
export interface AddressChange {
  id: string;
  body: WebhookAddressPatch;
}

export type JobBody =
  | { kind: 'create'; body: JobCreateBody; address?: AddressChange }
  | { kind: 'patch'; id: string; body: JobPatchBody; address?: AddressChange };

/** What the draft's webhook trigger is on the wire: a named address, or the settings of a new one. */
export function triggerOf(draft: JobDraft): JobTriggerInput {
  const { trigger, address } = draft;
  if (trigger.type !== 'webhook' || trigger.address !== '' || !address) return trigger;
  return {
    type: 'webhook',
    addressName: address.name.trim(),
    check: address.check,
    ...(address.secret !== undefined ? { secret: address.secret } : {}),
    ...(address.handshake !== undefined ? { handshake: address.handshake } : {}),
    ...(address.preset !== undefined ? { preset: address.preset } : {}),
    ...(trigger.path !== undefined ? { path: trigger.path } : {}),
  };
}

/** What changed in an existing address the editor opened, or nothing. */
export function addressChange(draft: JobDraft): AddressChange | undefined {
  const { trigger, address } = draft;
  if (
    trigger.type !== 'webhook' ||
    trigger.address === undefined ||
    trigger.address === '' ||
    !address?.from
  ) {
    return undefined;
  }
  const was = address.from;
  const body: WebhookAddressPatch = {};
  if (address.name !== was.name) body.name = address.name;
  if (address.preset !== was.preset) body.preset = address.preset ?? null;
  if (address.secret !== was.secret) body.secret = address.secret ?? null;
  if (!deepEqual(address.check, was.check)) body.check = address.check;
  if (!deepEqual(address.handshake, was.handshake)) body.handshake = address.handshake ?? null;
  return Object.keys(body).length > 0 ? { id: trigger.address, body } : undefined;
}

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
  const trigger = triggerOf(draft);
  const address = addressChange(draft);
  const name = draft.name.trim();
  const group = draft.group.trim();
  if (!base) {
    return {
      kind: 'create',
      ...(address ? { address } : {}),
      body: {
        name,
        enabled: draft.enabled,
        trigger,
        action: draft.action,
        ...(filter !== null ? { filter } : {}),
        ...(group !== '' ? { group } : {}),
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
  if (name !== was.name) body.name = name;
  if (draft.enabled !== was.enabled) body.enabled = draft.enabled;
  if (!deepEqual(draft.trigger, was.trigger)) body.trigger = trigger;
  if (filter !== base.filter) body.filter = filter;
  if (!deepEqual(draft.action, was.action)) body.action = draft.action;
  if (group !== was.group) body.group = group;
  if (!deepEqual(draft.gate, was.gate)) body.gate = draft.gate;
  if (!deepEqual(draft.window, was.window)) body.window = draft.window;
  if (draft.concurrency !== was.concurrency) body.concurrency = draft.concurrency;
  if (draft.timeoutMinutes !== was.timeoutMinutes) body.timeoutMinutes = draft.timeoutMinutes;
  if (!deepEqual(draft.queueing, was.queueing)) body.queueing = draft.queueing;
  if (draft.oneOff !== was.oneOff) body.oneOff = draft.oneOff;
  if (draft.wakeHost !== was.wakeHost) body.wakeHost = draft.wakeHost;
  return { kind: 'patch', id: base.id, body, ...(address ? { address } : {}) };
}

/** The writes a save makes. */
export interface JobWriter {
  patchAddress(id: string, body: WebhookAddressPatch): Promise<unknown>;
  createJob(body: JobCreateBody): Promise<unknown>;
  patchJob(id: string, body: JobPatchBody): Promise<unknown>;
}

/** Save the draft: an edited address first, so the job saves against its new settings. */
export async function saveJob(api: JobWriter, draft: JobDraft): Promise<Job> {
  const out = toBody(draft);
  if (out.address) await api.patchAddress(out.address.id, out.address.body);
  return (
    out.kind === 'create' ? await api.createJob(out.body) : await api.patchJob(out.id, out.body)
  ) as Job;
}
