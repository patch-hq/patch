import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { SensitiveUse } from '@patch/wire';
import { FolderNotFoundError } from '../chat/errors.js';
import type { Daemon } from '../chatRunner.js';
import {
  JobNotFoundError,
  JobsLinkOfflineError,
  type Job,
  type JobAction,
  type JobPatchBody,
  type JobsStore,
} from '../jobs-interface.js';
import { planWebhookWatch } from '../webhookWatch.js';
import {
  jobCreate,
  jobDelete,
  jobDisable,
  jobEnable,
  jobGateTest,
  jobPatch,
  jobRun,
  jobRuns,
  jobsList,
  jobWebhooks,
  webhookWatch,
  webhookWatchCancel,
  webhookWatchList,
} from '@patch/wire/control';
import { unmoved } from '../permission/folder.js';
import { heldJob, heldNewJob, jobLabel, type HeldJob } from '../permission/jobNeeds.js';
import { saidWords } from '../permission/words.js';
import type { Work } from '../permission/work.js';
import { callerChat, callerOf } from './caller.js';
import { refuse } from './errors.js';
import { asks, open, switchedOn, type RouteKit } from './kit.js';

export interface JobsDeps {
  /** Jobs store backing `patch jobs …`. Production: RemoteJobsStore. Tests: MemoryJobsStore. */
  jobs: JobsStore;
  daemon: Daemon;
}

function parseRunsLimit(raw: string | number | undefined): number {
  if (raw === undefined) return 50;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw refuse(400, 'invalid_input', `--limit must be a positive integer (got ${raw})`);
  }
  return Math.min(5000, n);
}

const STARTS_A_CHAT: ReadonlySet<JobAction['type']> = new Set(['spawn', 'continue']);

/** The URL path a watch's sender posts to: its address, not the job. */
function hookPathOf(job: { id: string; trigger: { type: string; address?: string } }): string {
  return `/api/webhooks/${job.trigger.type === 'webhook' && job.trigger.address ? job.trigger.address : job.id}`;
}

/** What reading `job` needs; nothing when the caller is free to. */
const reads = (job: Job | undefined, what: string): SensitiveUse[] =>
  job === undefined ? [] : [{ action: 'job.read', subject: { job: jobLabel(job), what } }];

/** What changing `job` needs; nothing when the caller is free to. */
const changes = (job: Job | undefined, change: string, value?: string): SensitiveUse[] =>
  job === undefined
    ? []
    : [
        {
          action: 'job.change',
          subject: { job: jobLabel(job), change, ...(value !== undefined ? { value } : {}) },
        },
      ];

export function registerJobs(app: FastifyInstance, kit: RouteKit, deps: JobsDeps): void {
  const { daemon } = deps;
  // The jobs live on the server; these routes are the agent's way to them.
  const jobFailure = (err: unknown): unknown => {
    const name = (err as Error).name;
    if (err instanceof FolderNotFoundError) return refuse(400, 'folder_not_found', err);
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

  const restricted = (req: FastifyRequest): boolean => {
    const caller = callerOf(req);
    return caller.kind === 'chat' && daemon.permissionMode.restrictedNow(caller.chatId);
  };
  /**
   * Whether the caller reads, runs and changes `job` unasked: a person every job, a chat its own. A restricted
   * turn no job: one says the address its sender posts to, and runs with no turn to hold to the restriction.
   */
  const freeTo = (req: FastifyRequest, job: Job): boolean => {
    const caller = callerOf(req);
    return caller.kind === 'host' || (job.ownerChatId === caller.chatId && !restricted(req));
  };
  /** The job `id` names when the caller must ask about it. */
  const asksAbout = async (req: FastifyRequest, id: string): Promise<Job | undefined> => {
    if (callerOf(req).kind === 'host') return undefined;
    const job = await jobCall(() => deps.jobs.get(id));
    if (!job) throw refuse(404, 'job_not_found', `job not found: ${id}`);
    return freeTo(req, job) ? undefined : job;
  };

  /**
   * A chat's write carries what holds that chat: its script or gate runs as that chat, whatever the
   * body says; a restricted one marks the job so; and its switched-off tools are off in every chat
   * the job starts. An edit that names no action may still change what such a chat is told, so it
   * carries them too.
   */
  const marked = <
    B extends Pick<
      JobPatchBody,
      'action' | 'gate' | 'commandChatId' | 'disabledTools' | 'restricted'
    >,
  >(
    req: FastifyRequest,
    body: B,
  ): B => {
    const caller = callerOf(req);
    if (caller.kind !== 'chat') return body;
    const starts = body.action === undefined || STARTS_A_CHAT.has(body.action.type);
    const off = starts ? daemon.chatState.require(caller.chatId).disabledTools : undefined;
    const runs = body.action?.type === 'script' || body.gate;
    return {
      ...body,
      commandChatId: runs ? caller.chatId : undefined,
      ...(restricted(req) ? { restricted: true as const } : {}),
      ...(off ? { disabledTools: [...new Set([...(body.disabledTools ?? []), ...off])] } : {}),
    };
  };

  const write = <B extends object, T>(
    { body, needs, pins }: HeldJob<B>,
    value: object,
    call: (body: B) => T | Promise<T>,
  ): Work<T> => ({
    uses: needs,
    value: { ...value, body, pins },
    run: () => {
      for (const pin of pins) unmoved(pin);
      return jobCall(() => call(body));
    },
  });

  kit.cliRoute(
    app,
    jobsList,
    asks(async ({ query, req }) => {
      const list = () => jobCall(() => deps.jobs.list());
      const own = (jobs: Job[]) => jobs.filter((job) => freeTo(req, job));
      const jobs = await list();
      const all = own(jobs).length === jobs.length;
      return {
        uses: all || query.unasked ? [] : [{ action: 'job.list', subject: {} }],
        value: null,
        run: async () => ({ jobs: query.unasked ? own(jobs) : all ? jobs : await list() }),
      };
    }),
  );
  kit.route(
    app,
    jobCreate,
    asks(({ body: asked, req }) =>
      jobCall(() => {
        const caller = callerOf(req);
        const body = marked(req, asked);
        const held =
          caller.kind === 'host'
            ? { body, needs: [], pins: [] }
            : heldNewJob(daemon, caller.chatId, body);
        return write(held, { op: 'create' }, async (job) => {
          const made = await deps.jobs.create(job);
          return { jobId: made.id, job: made };
        });
      }),
    ),
  );
  kit.route(
    app,
    jobPatch,
    asks(({ params: { id }, body: asked, req }) =>
      jobCall(async () => {
        const caller = callerOf(req);
        const body = marked(req, asked);
        const job = await asksAbout(req, id);
        const held =
          caller.kind === 'host'
            ? { body, needs: [], pins: [] }
            : heldJob(daemon, caller.chatId, body, body.name ?? job?.name, job !== undefined);
        const needs = [...changes(job, 'Change it', saidWords(held.body)), ...held.needs];
        return write({ ...held, needs }, { op: 'patch', id }, async (patch) => ({
          job: await deps.jobs.patch(id, patch),
        }));
      }),
    ),
  );
  /** A route that does one thing to the job it names. */
  const onJob = <T>(
    change: string,
    run: (id: string) => T | Promise<T>,
  ): ((ctx: { params: { id: string }; req: FastifyRequest }) => Promise<Work<T>>) => {
    return async ({ params: { id }, req }) => ({
      uses: changes(await asksAbout(req, id), change),
      value: { change, id },
      run: () => jobCall(() => run(id)),
    });
  };
  kit.cliRoute(
    app,
    jobDelete,
    asks(
      onJob('Delete it', async (id) => {
        if (!(await deps.jobs.delete(id))) throw refuse(404, 'job_not_found');
        return { ok: true };
      }),
    ),
  );
  kit.cliRoute(
    app,
    jobEnable,
    asks(onJob('Turn it on', async (id) => ({ job: await deps.jobs.enable(id) }))),
  );
  kit.cliRoute(
    app,
    jobDisable,
    asks(onJob('Turn it off', async (id) => ({ job: await deps.jobs.disable(id) }))),
  );
  kit.cliRoute(app, jobRun, asks(onJob('Run it now', (id) => deps.jobs.run(id))));
  // A chat's check is held to what that chat may write into a job.
  kit.cliRoute(
    app,
    jobGateTest,
    asks(({ body: asked, req }) => {
      const caller = callerOf(req);
      const body = marked(req, asked);
      const held =
        caller.kind === 'host'
          ? { body, needs: [], pins: [] }
          : heldJob(daemon, caller.chatId, body, 'Try a check', true);
      return write(held, { op: 'test-gate' }, ({ gate, commandChatId, restricted }) =>
        deps.jobs.testGate({ gate, commandChatId, restricted }),
      );
    }),
  );
  // patch_watch_webhook*: a job that belongs to the calling chat.
  kit.route(
    app,
    webhookWatch,
    switchedOn(({ body, req }) => {
      let plan: ReturnType<typeof planWebhookWatch>;
      try {
        plan = planWebhookWatch({ ...body, chatId: callerChat(req) });
      } catch (err) {
        throw refuse(400, 'invalid_input', err);
      }
      const { job: asked, secret, expiresAt } = plan;
      const job = marked(req, asked);
      return {
        use: {
          action: 'webhook.change',
          subject: {
            webhook: job.name,
            change:
              'Create a webhook that wakes this chat, and give the agent its address and secret',
            value: saidWords(body),
          },
        },
        run: async () => {
          const made = await jobCall(() => deps.jobs.create(job));
          return {
            ok: true,
            id: made.id,
            // A new hook is posted to `<server url>/api/webhooks/<address>` with
            // `Authorization: Bearer <secret>`; `patch hooks list` prints the full URL.
            hookPath: hookPathOf(made),
            secret,
            ...(expiresAt !== undefined ? { expiresAt: new Date(expiresAt).toISOString() } : {}),
          };
        },
      };
    }),
  );
  kit.route(
    app,
    webhookWatchList,
    asks(({ req }) => {
      const chatId = callerChat(req);
      return {
        uses: restricted(req) ? [{ action: 'job.list', subject: {} }] : [],
        value: 'watches',
        run: async () => {
          const jobs = await jobCall(() => deps.jobs.list());
          return {
            ok: true,
            watches: jobs
              .filter((j) => j.ownerChatId === chatId)
              .map((j) => ({
                id: j.id,
                hookPath: hookPathOf(j),
                ...(j.filter ? { filter: j.filter } : {}),
                ...(j.expiresAt !== undefined
                  ? { expiresAt: new Date(j.expiresAt).toISOString() }
                  : {}),
              })),
          };
        },
      };
    }),
  );
  kit.route(
    app,
    webhookWatchCancel,
    open(async ({ body: { id }, req }) => {
      const chatId = callerChat(req);
      const job = await jobCall(() => deps.jobs.get(id));
      // Someone else's job is reported as missing, the same as a job that is not there.
      if (!job || job.ownerChatId !== chatId)
        throw refuse(404, 'watch_not_found', `no watch ${id} in this chat`);
      await jobCall(() => deps.jobs.delete(id));
      return { ok: true };
    }),
  );
  // The run and webhook history are read from stores that keep it (the server's).
  // A malformed limit is a client error whichever store backs the route.
  kit.cliRoute(
    app,
    jobRuns,
    asks(async ({ params: { id }, query, req }) => {
      const limit = parseRunsLimit(query?.limit);
      return {
        uses: reads(await asksAbout(req, id), 'Its runs'),
        value: { read: 'runs', id, limit },
        run: async () => ({ runs: await jobCall(() => deps.jobs.runs(id, limit)) }),
      };
    }),
  );
  kit.cliRoute(
    app,
    jobWebhooks,
    asks(async ({ params: { id }, query, req }) => {
      const limit = parseRunsLimit(query?.limit);
      const job = await asksAbout(req, id);
      return {
        uses:
          job === undefined
            ? []
            : [
                {
                  action: 'webhook.read',
                  subject: {
                    webhook: `The job ${jobLabel(job)}`,
                    what: 'The requests it received',
                  },
                },
              ],
        value: { read: 'webhooks', id, limit },
        run: async () => ({ webhooks: await jobCall(() => deps.jobs.webhooks(id, limit)) }),
      };
    }),
  );
}
