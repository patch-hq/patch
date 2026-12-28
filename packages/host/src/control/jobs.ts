import type { FastifyInstance, FastifyRequest } from 'fastify';
import { agentsControlChatsOff } from '@patch/wire';
import { startUnder, toolsOffIn } from '../chat/confinement.js';
import { FolderNotFoundError } from '../chat/errors.js';
import type { Daemon } from '../chatRunner.js';
import {
  JobNotFoundError,
  JobsLinkOfflineError,
  type Job,
  type JobAction,
  type JobCreateBody,
  type JobPatchBody,
  type JobsStore,
} from '../jobs-interface.js';
import { reachesHostKeys } from '../keyGuard.js';
import { patchHomeOf } from '../meta.js';
import { prompts } from '../promptStore.js';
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
import { callerChat, callerOf, reaching } from './caller.js';
import { chatFailure, refuse } from './errors.js';
import type { RouteKit } from './kit.js';
import { spawnStart } from './spawn.js';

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

  /**
   * Whether the caller sees and changes `job`: a person every job, a chat its own. A stored job
   * names its chat only when it is that chat's watch or subscription, so any other job is a
   * chat's to touch only once `agentsControlChats` is on.
   */
  const mayManage = (req: FastifyRequest, job: Pick<Job, 'ownerChatId'>): boolean => {
    const caller = callerOf(req);
    return (
      caller.kind === 'host' ||
      job.ownerChatId === caller.chatId ||
      daemon.opts.agentsControlChats()
    );
  };

  const switchOff = (req: FastifyRequest, what: string) =>
    refuse(
      403,
      'agents_control_chats_off',
      agentsControlChatsOff(`${req.method} ${req.routeOptions.url} on ${what}`),
    );

  /** `id`, on a route that reads or changes that job. */
  const managed = async (req: FastifyRequest, id: string): Promise<string> => {
    // A job naming no chat: whoever manages that manages every job.
    if (mayManage(req, {})) return id;
    const job = await deps.jobs.get(id);
    if (!job) throw refuse(404, 'job_not_found', `job not found: ${id}`);
    if (!mayManage(req, job)) throw switchOff(req, `job ${id}, which is not this chat's own,`);
    return id;
  };

  /** The folder a job's command runs in when a chat writes it: a command run unasked, as a watch is. */
  const commandFolder = (
    chatId: string,
    at: { hostId: string; folder: string; command: string },
  ): string => {
    const guard = { patchHome: patchHomeOf(daemon.metaStore), cwd: at.folder };
    if (reachesHostKeys('patch_job', { command: at.command }, guard)) {
      throw refuse(403, 'host_keys', prompts.text('denial.host-keys'));
    }
    try {
      return startUnder(
        'patch_watch',
        daemon.chatState.require(chatId),
        { folder: at.folder, onAnotherHost: at.hostId !== daemon.hostId },
        daemon.opts.agentsControlChats(),
      ).folder;
    } catch (err) {
      throw err instanceof FolderNotFoundError ? err : chatFailure(err);
    }
  };

  /** A chat's job action, held to what that chat may itself do: start a chat, run a command unasked, message a chat. */
  const actionOf = (req: FastifyRequest, chatId: string, action: JobAction): JobAction => {
    if (action.type === 'message') {
      return { ...action, chatId: reaching(req, action.chatId, daemon) };
    }
    if (action.type === 'script') return { ...action, folder: commandFolder(chatId, action) };
    // Another job's chat is outside the caller's lineage, and runs under its own mode.
    if (
      action.type === 'continue' &&
      action.shareKey === true &&
      !daemon.opts.agentsControlChats()
    ) {
      throw switchOff(req, 'a job that joins other jobs’ chats (shareKey)');
    }
    const { folder, permissionMode } = {
      ...action,
      ...spawnStart(daemon, req, { ...action, hidden: action.startHidden }, action.hostId),
    };
    return { ...action, folder, ...(permissionMode !== undefined ? { permissionMode } : {}) };
  };

  /** A create or patch body as the caller may write it: a person's as it is, a chat's with its action and gate held to that chat. */
  const written = <B extends Pick<JobPatchBody, 'action' | 'gate'>>(
    req: FastifyRequest,
    body: B,
  ): B => {
    const caller = callerOf(req);
    if (caller.kind === 'host') return body;
    const { action, gate } = body;
    return {
      ...body,
      ...(action ? { action: actionOf(req, caller.chatId, action) } : {}),
      ...(gate ? { gate: { ...gate, folder: commandFolder(caller.chatId, gate) } } : {}),
    };
  };

  /** A create body as the caller may write it: a chat's own job names that chat, whatever the body said. */
  const created = (req: FastifyRequest, body: JobCreateBody): JobCreateBody => {
    const caller = callerOf(req);
    if (caller.kind === 'host') return body;
    if (body.ownerChatId === undefined) {
      if (!daemon.opts.agentsControlChats()) throw switchOff(req, 'a job that outlives this chat');
      return written(req, body);
    }
    return { ...written(req, body), ownerChatId: caller.chatId };
  };

  /**
   * A chat's write carries what holds that chat: a restricted one marks the job so, and its
   * switched-off tools are off in every chat the job starts. An edit that names no action may
   * still change what such a chat is told, so it carries them too.
   */
  const marked = <B extends Pick<JobPatchBody, 'action' | 'disabledTools' | 'restricted'>>(
    req: FastifyRequest,
    body: B,
  ): B => {
    const caller = callerOf(req);
    if (caller.kind !== 'chat') return body;
    const starts = body.action === undefined || STARTS_A_CHAT.has(body.action.type);
    const off = starts ? toolsOffIn(daemon.chatState.require(caller.chatId)) : [];
    return {
      ...body,
      ...(daemon.permissionMode.restrictedNow(caller.chatId) ? { restricted: true as const } : {}),
      ...(off.length > 0
        ? { disabledTools: [...new Set([...(body.disabledTools ?? []), ...off])] }
        : {}),
    };
  };

  kit.cliRoute(app, jobsList, async ({ req }) => ({
    jobs: (await jobCall(() => deps.jobs.list())).filter((job) => mayManage(req, job)),
  }));
  kit.route(app, jobCreate, async ({ body, req }) => {
    const job = await jobCall(() => deps.jobs.create(marked(req, created(req, body))));
    return { jobId: job.id, job };
  });
  kit.route(app, jobPatch, async ({ params, body, req }) => ({
    job: await jobCall(async () =>
      deps.jobs.patch(await managed(req, params.id), marked(req, written(req, body))),
    ),
  }));
  kit.cliRoute(app, jobDelete, async ({ params, req }) => {
    await jobCall(async () => {
      if (!(await deps.jobs.delete(await managed(req, params.id)))) {
        throw refuse(404, 'job_not_found');
      }
    });
    return { ok: true };
  });
  kit.cliRoute(app, jobEnable, async ({ params, req }) => ({
    job: await jobCall(async () => deps.jobs.enable(await managed(req, params.id))),
  }));
  kit.cliRoute(app, jobDisable, async ({ params, req }) => ({
    job: await jobCall(async () => deps.jobs.disable(await managed(req, params.id))),
  }));
  /** Firing a job or trying a check runs something at once, with no turn to clamp: not a restricted chat's to ask for. */
  const notRestricted = (req: FastifyRequest): void => {
    const caller = callerOf(req);
    if (caller.kind === 'chat' && daemon.permissionMode.restrictedNow(caller.chatId)) {
      throw refuse(
        403,
        'restricted_chat',
        'a restricted chat cannot run a job or test a check; ask a person to do it',
      );
    }
  };
  kit.cliRoute(app, jobRun, async ({ params, req }) => {
    notRestricted(req);
    return jobCall(async () => deps.jobs.run(await managed(req, params.id)));
  });
  // A chat's check is held to what that chat may write into a job.
  kit.cliRoute(app, jobGateTest, async ({ body, req }) => {
    notRestricted(req);
    return jobCall(() => deps.jobs.testGate(written(req, body).gate));
  });
  // patch_watch_webhook*: a job that belongs to the calling chat.
  kit.route(app, webhookWatch, async ({ body, req }) => {
    let plan: ReturnType<typeof planWebhookWatch>;
    try {
      plan = planWebhookWatch({ ...body, chatId: callerChat(req) });
    } catch (err) {
      throw refuse(400, 'invalid_input', err);
    }
    const { secret, expiresAt } = plan;
    const job = await jobCall(() => deps.jobs.create(marked(req, plan.job)));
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
  kit.cliRoute(app, jobRuns, async ({ params, query, req }) => ({
    runs: await jobCall(async () => {
      const limit = parseRunsLimit(query?.limit);
      return deps.jobs.runs(await managed(req, params.id), limit);
    }),
  }));
  kit.cliRoute(app, jobWebhooks, async ({ params, query, req }) => ({
    webhooks: await jobCall(async () => {
      const limit = parseRunsLimit(query?.limit);
      return deps.jobs.webhooks(await managed(req, params.id), limit);
    }),
  }));
}
