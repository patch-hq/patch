import type { Job, JobTrigger } from '@patch/wire/jobs';
import { describeTrigger } from '../../../lib/jobDescribe.js';
import { toolLabel } from '@patch/wire';
import { describeTrigger } from '@patch/wire';
import { toolLabel } from '../../../lib/toolsCatalog.js';

/** What a `patch_job_*` row announces. */
interface JobCallRow {
  /** Past-tense verb for the mutation — "Job created", "Job disabled". */
  verb: string;
  /** The job's name where the call or its result names it. */
  name: string | null;
  /** Schedule, via the SAME derivation the Jobs list row uses. */
  trigger: string | null;
  /** Id to link to, from the result or from the args it was called with. */
  jobId: string | null;
}

/** The mutating `patch_job_*` tools and what each one DID. */
export const JOB_CALL_VERBS: Record<string, string> = {
  patch_job_create: 'Job created',
  patch_job_update: 'Job updated',
  patch_job_delete: 'Job deleted',
  patch_job_enable: 'Job enabled',
  patch_job_disable: 'Job disabled',
};

/** A `{ jobId, job }` ack, however the tool layer happened to wrap it. */
function asJobAck(value: unknown): { jobId?: string; job?: Job } | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const jobId = typeof v['jobId'] === 'string' ? v['jobId'] : undefined;
  const job = typeof v['job'] === 'object' && v['job'] !== null ? (v['job'] as Job) : undefined;
  if (jobId === undefined && job === undefined) return null;
  return { jobId, job };
}

/** Unwrap a job ack from a tool result. */
function jobAckPayload(result: unknown): { jobId?: string; job?: Job } | null {
  const direct = asJobAck(result);
  if (direct) return direct;
  if (typeof result !== 'object' || result === null) return null;
  const content = Array.isArray(result) ? result : (result as Record<string, unknown>)['content'];
  if (!Array.isArray(content)) return null;
  for (const block of content) {
    if (typeof block !== 'object' || block === null) continue;
    const text = (block as Record<string, unknown>)['text'];
    if (typeof text !== 'string') continue;
    try {
      const parsed = asJobAck(JSON.parse(text));
      if (parsed) return parsed;
    } catch {
      // Not this block — a job ack is always valid JSON, so a block that isn't simply is not the ack.
    }
  }
  return null;
}

/** A value shaped enough like a trigger for `describeTrigger` to read it. */
function asTrigger(value: unknown): JobTrigger | null {
  if (typeof value !== 'object' || value === null) return null;
  return typeof (value as Record<string, unknown>)['type'] === 'string'
    ? (value as JobTrigger)
    : null;
}

/** What a `patch_job_*` call should announce, or null for a call that is not a job mutation. */
export function jobCallRow(
  tool: string | undefined,
  args: Record<string, unknown>,
  result: unknown,
): JobCallRow | null {
  if (!tool) return null;
  const verb = JOB_CALL_VERBS[toolLabel(tool)];
  if (!verb) return null;
  const ack = jobAckPayload(result);
  const job = ack?.job;
  const name = job?.name ?? (typeof args['name'] === 'string' ? args['name'] : null);
  const trigger = asTrigger(job?.trigger) ?? asTrigger(args['trigger']);
  const jobId = ack?.jobId ?? job?.id ?? (typeof args['jobId'] === 'string' ? args['jobId'] : null);
  return { verb, name, trigger: trigger ? describeTrigger(trigger) : null, jobId };
}

/** A `{ id, label }` delegate-create ack, however the tool layer wrapped it. */
function asDelegateAck(value: unknown): { id: string; label: string } | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const id = v['id'];
  const label = v['label'];
  if (typeof id === 'string' && id !== '' && typeof label === 'string' && label !== '') {
    return { id, label };
  }
  return null;
}

/** Unwrap `patch_delegate`'s `{ id, label }` ack from its tool result. */
export function delegateAckPayload(result: unknown): { id: string; label: string } | null {
  const direct = asDelegateAck(result);
  if (direct) return direct;
  if (typeof result !== 'object' || result === null) return null;
  const content = Array.isArray(result) ? result : (result as Record<string, unknown>)['content'];
  if (!Array.isArray(content)) return null;
  for (const block of content) {
    if (typeof block !== 'object' || block === null) continue;
    const text = (block as Record<string, unknown>)['text'];
    if (typeof text !== 'string') continue;
    try {
      const parsed = asDelegateAck(JSON.parse(text));
      if (parsed) return parsed;
    } catch {
      // Not this block.
    }
  }
  return null;
}
