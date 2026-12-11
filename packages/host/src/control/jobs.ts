import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  JobNotFoundError,
  JobCreate as JobCreateSchema,
  JobUpdate as JobUpdateSchema,
  JobsLinkOfflineError,
  type AsyncJobsInterface,
} from '../jobs-interface.js';
import { planWebhookWatch } from '../webhookWatch.js';
import { registerBackground, type BackgroundDeps } from './background.js';
import { parse, refuse } from './errors.js';
import type { RouteKit } from './kit.js';

export interface JobsDeps extends BackgroundDeps {
  /** Jobs store backing patch_job_*. Production: RemoteJobsStore. Tests: MemoryJobsStore. */
  jobs: AsyncJobsInterface;
}

function parseRunsLimit(raw: string | undefined): number {
  if (raw === undefined) return 50;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw refuse(400, 'invalid_input', `--limit must be a positive integer (got ${raw})`);
  }
  return Math.min(5000, n);
}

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

export function registerJobs(app: FastifyInstance, kit: RouteKit, deps: JobsDeps): void {
  const { toolLog } = kit;
  registerBackground(app, kit, deps);

  // The jobs live on the server; these routes are the agent's way to them.
  const jobFailure = (err: unknown): unknown => {
    const name = (err as Error).name;
    if (err instanceof JobNotFoundError || name === 'JobNotFoundError') {
      return refuse(404, 'job_not_found', err);
    }
    if (err instanceof JobsLinkOfflineError) return refuse(503, 'link_offline', err);
    if (name === 'JobInvalidInputError') return refuse(400, 'invalid_input', err);
    return err;
  };
  /** A job tool call: logged when it has a tool name, the store's failures answered with their status. */
  const jobCall = async <T>(tool: string | undefined, call: () => T | Promise<T>): Promise<T> => {
    const start = Date.now();
    try {
      const value = await call();
      if (tool) toolLog({ tool, durationMs: Date.now() - start, ok: true });
      return value;
    } catch (err) {
      throw jobFailure(err);
    }
  };
  app.get('/internal/jobs', async () => ({
    jobs: await jobCall('patch_job_list', () => deps.jobs.list()),
  }));
  app.post('/internal/jobs', async (req) => {
    const job = await jobCall('patch_job_create', () =>
      deps.jobs.create(parse(JobCreateSchema, req.body)),
    );
    return { jobId: job.id, job };
  });
  app.patch<{ Params: { id: string } }>('/internal/jobs/:id', async (req) => {
    const patch = parse(JobUpdateSchema, req.body);
    return { job: await jobCall('patch_job_update', () => deps.jobs.patch(req.params.id, patch)) };
  });
  app.delete<{ Params: { id: string } }>('/internal/jobs/:id', async (req) => {
    await jobCall('patch_job_delete', async () => {
      if (!(await deps.jobs.delete(req.params.id))) throw refuse(404, 'job_not_found');
    });
    return { ok: true };
  });
  for (const action of ['enable', 'disable'] as const) {
    app.post<{ Params: { id: string } }>(`/internal/jobs/:id/${action}`, async (req) => ({
      job: await jobCall(undefined, () => deps.jobs[action](req.params.id)),
    }));
  }
  // patch_watch_webhook*: a job that belongs to the calling chat.
  app.post('/internal/webhook-watch', async (req) => {
    const body = parse(WebhookWatchBody, req.body);
    let plan: ReturnType<typeof planWebhookWatch>;
    try {
      plan = planWebhookWatch(body);
    } catch (err) {
      throw refuse(400, 'invalid_input', err);
    }
    const { secret, expiresAt } = plan;
    const job = await jobCall('patch_watch_webhook', () => deps.jobs.create(plan.job));
    return {
      ok: true,
      id: job.id,
      // A new hook is posted to `<server url>/api/webhooks/<id>` with
      // `Authorization: Bearer <secret>`; `patch hooks list` prints the full URL.
      ...(secret !== undefined
        ? { hookPath: `/api/webhooks/${job.id}`, secret }
        : { tapping: body.jobId }),
      ...(expiresAt !== undefined ? { expiresAt: new Date(expiresAt).toISOString() } : {}),
    };
  });
  app.get('/internal/webhook-watch', async (req) => {
    const { chatId } = parse(WebhookWatchListQuery, req.query);
    const jobs = await jobCall('patch_watch_webhook_list', () => deps.jobs.list());
    return {
      ok: true,
      watches: jobs
        .filter((j) => j.ownerChatId === chatId)
        .map((j) => ({
          id: j.id,
          ...(j.trigger.type === 'tap'
            ? { tapping: j.trigger.jobId }
            : { hookPath: `/api/webhooks/${j.id}` }),
          ...(j.filter ? { filter: j.filter } : {}),
          ...(j.expiresAt !== undefined ? { expiresAt: new Date(j.expiresAt).toISOString() } : {}),
        })),
    };
  });
  app.post('/internal/webhook-watch/cancel', async (req) => {
    const { chatId, id } = parse(WebhookWatchCancelBody, req.body);
    const job = await jobCall(undefined, () => deps.jobs.get(id));
    // Someone else's job is reported as missing, the same as a job that is not there.
    if (!job || job.ownerChatId !== chatId)
      throw refuse(404, 'watch_not_found', `no watch ${id} in this chat`);
    await jobCall('patch_watch_webhook_cancel', () => deps.jobs.delete(id));
    return { ok: true };
  });
  // The run and webhook history are read from stores that keep it (the server's).
  for (const [what, key] of [
    ['runs', 'runs'],
    ['webhooks', 'webhooks'],
  ] as const) {
    app.get<{ Params: { id: string }; Querystring: { limit?: string } }>(
      `/internal/jobs/:id/${what}`,
      async (req) => {
        // A malformed limit is a client error whichever store backs the route.
        const runsLimit = parseRunsLimit(req.query?.limit);
        const store = deps.jobs as unknown as Record<string, unknown>;
        const read = store[key] as ((id: string, limit?: number) => Promise<unknown[]>) | undefined;
        if (typeof read !== 'function') {
          throw refuse(501, `${what} not supported by this jobs store`);
        }
        return {
          [what]: await jobCall(undefined, () => read.call(store, req.params.id, runsLimit)),
        };
      },
    );
  }
}
