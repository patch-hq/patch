import { z } from 'zod';
import {
  Job,
  JobCreateBody,
  JobGateTestBody,
  JobGateTestResult,
  JobManualRun,
  JobPatchBody,
} from '../jobs.js';
import { route } from './route.js';

/** A watch only ever belongs to the calling chat. */
const WebhookWatchBody = z
  .object({
    filter: z.string().min(1).optional(),
    message: z.string().min(1).optional(),
    until: z.string().optional(),
    for: z.union([z.string(), z.number()]).optional(),
  })
  .strict();
const WebhookWatchCancelBody = z.object({ id: z.string().min(1) }).strict();

export const webhookWatch = route({
  method: 'POST',
  path: '/internal/webhook-watch',
  body: WebhookWatchBody,
  result: z.object({
    ok: z.boolean(),
    id: z.string(),
    hookPath: z.string().optional(),
    secret: z.string().optional(),
    expiresAt: z.string().optional(),
  }),
});

export const webhookWatchList = route({
  method: 'GET',
  path: '/internal/webhook-watch',
  result: z.object({ ok: z.boolean(), watches: z.array(z.unknown()) }),
});

export const webhookWatchCancel = route({
  method: 'POST',
  path: '/internal/webhook-watch/cancel',
  body: WebhookWatchCancelBody,
  result: z.object({ ok: z.boolean() }),
});

const JobParams = z.object({ id: z.string() });
const HistoryQuery = z.object({ limit: z.union([z.string(), z.number()]).optional() });

/** The jobs live on the server; these routes reach them through the host's link. */
export const jobsList = route({
  method: 'GET',
  path: '/internal/jobs',
  /** `unasked`: only the caller's own, for looking one job up without a person being asked. */
  query: z.object({ unasked: z.literal('true').optional() }),
  result: z.object({ jobs: z.array(Job) }),
});

export const jobCreate = route({
  method: 'POST',
  path: '/internal/jobs',
  body: JobCreateBody,
  result: z.object({ jobId: z.string(), job: Job }),
});

export const jobPatch = route({
  method: 'PATCH',
  path: '/internal/jobs/:id',
  params: JobParams,
  body: JobPatchBody,
  result: z.object({ job: Job }),
});

export const jobDelete = route({
  method: 'DELETE',
  path: '/internal/jobs/:id',
  params: JobParams,
  result: z.object({ ok: z.boolean() }),
});

export const jobEnable = route({
  method: 'POST',
  path: '/internal/jobs/:id/enable',
  params: JobParams,
  result: z.object({ job: Job }),
});

export const jobDisable = route({
  method: 'POST',
  path: '/internal/jobs/:id/disable',
  params: JobParams,
  result: z.object({ job: Job }),
});

/** Fire a job's action once, now. */
export const jobRun = route({
  method: 'POST',
  path: '/internal/jobs/:id/run',
  params: JobParams,
  result: JobManualRun,
});

/** Run a check once, for a job that may not be saved: nothing is recorded, nothing starts. */
export const jobGateTest = route({
  method: 'POST',
  path: '/internal/jobs/gate-test',
  body: JobGateTestBody,
  result: JobGateTestResult,
});

/** A page of a job's run history, from the store that keeps it. */
export const jobRuns = route({
  method: 'GET',
  path: '/internal/jobs/:id/runs',
  params: JobParams,
  query: HistoryQuery,
  result: z.object({ runs: z.array(z.unknown()) }),
});

export const jobWebhooks = route({
  method: 'GET',
  path: '/internal/jobs/:id/webhooks',
  params: JobParams,
  query: HistoryQuery,
  result: z.object({ webhooks: z.array(z.unknown()) }),
});
