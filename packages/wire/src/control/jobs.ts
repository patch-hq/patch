import { z } from 'zod';
import { Job, JobCreateBody, JobPatchBody } from '../jobs.js';
import { route } from './route.js';

/** `chatId` is baked in by the MCP child, so a watch only ever belongs to the calling chat. */
const WebhookWatchBody = z
  .object({
    chatId: z.string().min(1),
    jobId: z.string().min(1).optional(),
    filter: z.string().min(1).optional(),
    message: z.string().min(1).optional(),
    until: z.string().optional(),
    for: z.union([z.string(), z.number()]).optional(),
  })
  .strict();
const WebhookWatchListQuery = z.object({ chatId: z.string().min(1) }).strict();
const WebhookWatchCancelBody = z
  .object({ chatId: z.string().min(1), id: z.string().min(1) })
  .strict();

export const webhookWatch = route({
  method: 'POST',
  path: '/internal/webhook-watch',
  body: WebhookWatchBody,
  result: z.object({
    ok: z.boolean(),
    id: z.string(),
    hookPath: z.string().optional(),
    secret: z.string().optional(),
    tapping: z.string().optional(),
    expiresAt: z.string().optional(),
  }),
});

export const webhookWatchList = route({
  method: 'GET',
  path: '/internal/webhook-watch',
  query: WebhookWatchListQuery,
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
