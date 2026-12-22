import type { FastifyInstance } from 'fastify';
import { JobNotFoundError, JobsLinkOfflineError, type JobsStore } from '../jobs-interface.js';
import { planWebhookWatch } from '../webhookWatch.js';
import {
  jobCreate,
  jobDelete,
  jobDisable,
  jobEnable,
  jobPatch,
  jobRuns,
  jobsList,
  jobWebhooks,
  webhookWatch,
  webhookWatchCancel,
  webhookWatchList,
} from '@patch/wire/control';
import { callerChat } from './caller.js';
import { refuse } from './errors.js';
import type { RouteKit } from './kit.js';

export interface JobsDeps {
  /** Jobs store backing patch_job_*. Production: RemoteJobsStore. Tests: MemoryJobsStore. */
  jobs: JobsStore;
}

function parseRunsLimit(raw: string | number | undefined): number {
  if (raw === undefined) return 50;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw refuse(400, 'invalid_input', `--limit must be a positive integer (got ${raw})`);
  }
  return Math.min(5000, n);
}

/** The URL path a watch's sender posts to: its address, not the job. */
function hookPathOf(job: { id: string; trigger: { type: string; address?: string } }): string {
  return `/api/webhooks/${job.trigger.type === 'webhook' && job.trigger.address ? job.trigger.address : job.id}`;
}

export function registerJobs(app: FastifyInstance, kit: RouteKit, deps: JobsDeps): void {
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
  /** A job tool call, the store's failures answered with their status. */
  const jobCall = async <T>(call: () => T | Promise<T>): Promise<T> => {
    try {
      return await call();
    } catch (err) {
      throw jobFailure(err);
    }
  };
  kit.cliRoute(app, jobsList, async () => ({ jobs: await jobCall(() => deps.jobs.list()) }));
  kit.route(app, jobCreate, async ({ body }) => {
    const job = await jobCall(() => deps.jobs.create(body));
    return { jobId: job.id, job };
  });
  kit.route(app, jobPatch, async ({ params, body }) => ({
    job: await jobCall(() => deps.jobs.patch(params.id, body)),
  }));
  kit.cliRoute(app, jobDelete, async ({ params }) => {
    await jobCall(async () => {
      if (!(await deps.jobs.delete(params.id))) throw refuse(404, 'job_not_found');
    });
    return { ok: true };
  });
  kit.cliRoute(app, jobEnable, async ({ params }) => ({
    job: await jobCall(() => deps.jobs.enable(params.id)),
  }));
  kit.cliRoute(app, jobDisable, async ({ params }) => ({
    job: await jobCall(() => deps.jobs.disable(params.id)),
  }));
  // patch_watch_webhook*: a job that belongs to the calling chat.
  kit.route(app, webhookWatch, async ({ body, req }) => {
    let plan: ReturnType<typeof planWebhookWatch>;
    try {
      plan = planWebhookWatch({ ...body, chatId: callerChat(req) });
    } catch (err) {
      throw refuse(400, 'invalid_input', err);
    }
    const { secret, expiresAt } = plan;
    const job = await jobCall(() => deps.jobs.create(plan.job));
    return {
      ok: true,
      id: job.id,
      // A new hook is posted to `<server url>/api/webhooks/<address>` with
      // `Authorization: Bearer <secret>`; `patch hooks list` prints the full URL.
      hookPath: hookPathOf(job),
      secret,
      ...(expiresAt !== undefined ? { expiresAt: new Date(expiresAt).toISOString() } : {}),
    };
  });
  kit.route(app, webhookWatchList, async ({ req }) => {
    const chatId = callerChat(req);
    const jobs = await jobCall(() => deps.jobs.list());
    return {
      ok: true,
      watches: jobs
        .filter((j) => j.ownerChatId === chatId)
        .map((j) => ({
          id: j.id,
          hookPath: hookPathOf(j),
          ...(j.filter ? { filter: j.filter } : {}),
          ...(j.expiresAt !== undefined ? { expiresAt: new Date(j.expiresAt).toISOString() } : {}),
        })),
    };
  });
  kit.route(app, webhookWatchCancel, async ({ body: { id }, req }) => {
    const chatId = callerChat(req);
    const job = await jobCall(() => deps.jobs.get(id));
    // Someone else's job is reported as missing, the same as a job that is not there.
    if (!job || job.ownerChatId !== chatId)
      throw refuse(404, 'watch_not_found', `no watch ${id} in this chat`);
    await jobCall(() => deps.jobs.delete(id));
    return { ok: true };
  });
  // The run and webhook history are read from stores that keep it (the server's).
  // A malformed limit is a client error whichever store backs the route.
  kit.cliRoute(app, jobRuns, async ({ params, query }) => ({
    runs: await jobCall(() => deps.jobs.runs(params.id, parseRunsLimit(query?.limit))),
  }));
  kit.cliRoute(app, jobWebhooks, async ({ params, query }) => ({
    webhooks: await jobCall(() => deps.jobs.webhooks(params.id, parseRunsLimit(query?.limit))),
  }));
}
