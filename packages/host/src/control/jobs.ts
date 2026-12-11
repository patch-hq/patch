import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { TimersRequestEvent, parseDelayMs, spokenTime } from '@patch/wire';
import type { TimerRequest } from '@patch/wire';
import { accountTimeZone } from '../accountTime.js';
import type { Daemon } from '../chatRunner.js';
import {
  JobNotFoundError,
  JobCreate as JobCreateSchema,
  JobUpdate as JobUpdateSchema,
  JobsLinkOfflineError,
  type AsyncJobsInterface,
  type JobCreateBody,
} from '../jobs-interface.js';
import { chatFailure, parse, refuse } from './errors.js';
import type { RouteKit } from './kit.js';

export interface JobsDeps {
  daemon: Daemon;
  /** Jobs store backing patch_job_*. Production: RemoteJobsStore. Tests: MemoryJobsStore. */
  jobs: AsyncJobsInterface;
  /** The server-held timer store, the same one the voice reaches. Resolves with the sentence to return; rejects with a refusal. */
  timers: (req: TimerRequest) => Promise<string>;
}

function parseRunsLimit(
  raw: string | undefined,
): { ok: true; value: number } | { ok: false; message: string } {
  if (raw === undefined) return { ok: true, value: 50 };
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    return { ok: false, message: `--limit must be a positive integer (got ${raw})` };
  }
  return { ok: true, value: Math.min(5000, n) };
}

function wakeSummary(rec: {
  fireAt: number;
  every?: number | undefined;
  notAfter?: number | undefined;
  message: string;
}) {
  return {
    fireAt: rec.fireAt,
    fireAtSpoken: spokenTime(rec.fireAt, Date.now(), accountTimeZone()),
    ...(rec.every !== undefined ? { everyMs: rec.every } : {}),
    ...(rec.notAfter !== undefined
      ? { notAfterSpoken: spokenTime(rec.notAfter, Date.now(), accountTimeZone()) }
      : {}),
    message: rec.message,
  };
}

// spec/02 § Self-wake. The MCP child bakes `chatId` from PATCH_CHAT_ID, so a
// wake always self-targets the calling chat. `patch_loop` posts here too —
// same primitive, `every` is the one extra field that turns it into a loop
// (`02-host.md` § Self-wake) — there is no separate internal route for it.
const WakeBody = z
  .object({
    chatId: z.string().min(1),
    message: z.string().min(1),
    /** Relative delay ("10m", "1h30m", "90s", "PT10M", or seconds). */
    in: z.union([z.string(), z.number()]).optional(),
    /** Absolute fire time (ISO 8601). Exactly one of `in`/`at`/`every`-alone. */
    at: z.string().optional(),
    /**
     * Recurring interval (same duration grammar as `in`). Present = a loop:
     * the host re-arms on every fire instead of clearing (`patch_loop`).
     */
    every: z.union([z.string(), z.number()]).optional(),
    /** Optional validity cutoff (ISO 8601) — drop the wake if it fires past this. */
    notAfter: z.string().optional(),
  })
  .strict();

const WakeCancelBody = z.object({ chatId: z.string().min(1) }).strict();

// patch_watch_webhook / _list / _cancel (spec/08 § Chat watches). `chatId` is
// baked in by the MCP child, so a watch only ever belongs to the calling chat.
const WebhookWatchBody = z
  .object({
    chatId: z.string().min(1),
    /** An existing webhook job to tap; omitted creates a new hook for this watch. */
    jobId: z.string().min(1).optional(),
    /** JSONata over `{ payload, now }`; omitted delivers everything. */
    filter: z.string().min(1).optional(),
    /** What the delivered turn says before the payload. */
    message: z.string().min(1).optional(),
    /** Stop watching at this time (ISO 8601). At most one of `until` / `for`. */
    until: z.string().optional(),
    /** Stop watching after this long ("2h", "90m", or seconds). */
    for: z.union([z.string(), z.number()]).optional(),
  })
  .strict();
const WebhookWatchListQuery = z.object({ chatId: z.string().min(1) }).strict();
const WebhookWatchCancelBody = z
  .object({ chatId: z.string().min(1), id: z.string().min(1) })
  .strict();

// patch_watch. The MCP child bakes `chatId` from PATCH_CHAT_ID, same as wake —
// a watch always belongs to the chat that started it.
const WatchStartBody = z
  .object({
    chatId: z.string().min(1),
    command: z.string().min(1),
    description: z.string().min(1),
    timeoutSec: z.number().int().positive(),
    checkInSec: z.number().int().positive().optional(),
    wakeOnMatch: z.string().min(1).optional(),
    rerunOnReboot: z.boolean().optional(),
    cwd: z.string().min(1).optional(),
  })
  .strict();

const WatchStopBody = z.object({ chatId: z.string().min(1) }).strict();

const TimerRequestBody = TimersRequestEvent.omit({ type: true, requestId: true, deviceId: true });

export function registerJobs(app: FastifyInstance, kit: RouteKit, deps: JobsDeps): void {
  const { daemon } = deps;
  const { logged, limit, toolLog } = kit;
  // patch_wake_me — schedule a durable self-wake (spec/02 § Self-wake).
  app.post('/internal/wake', async (req) => {
    const { chatId, message, in: inDelay, at, every, notAfter } = parse(WakeBody, req.body);
    // patch_loop reuses this same route (`every` set, `in`/`at` omitted), so
    // the tool-log name reflects which tool actually called it.
    const tool = every !== undefined ? 'patch_loop' : 'patch_wake_me';
    return logged({ tool, callerChatId: chatId }, () => {
      limit(`wake:${chatId}`);
      let res: ReturnType<typeof daemon.wakes.schedule>;
      try {
        res = daemon.wakes.schedule(chatId, {
          message,
          ...(inDelay !== undefined ? { in: inDelay } : {}),
          ...(at !== undefined ? { at } : {}),
          ...(every !== undefined ? { every } : {}),
          ...(notAfter !== undefined ? { notAfter } : {}),
        });
      } catch (err) {
        throw chatFailure(err);
      }
      const fireAtSpoken = spokenTime(res.fireAt, Date.now(), accountTimeZone());
      if (res.unchanged) {
        return {
          ok: true,
          fireAt: res.fireAt,
          fireAtSpoken,
          unchanged: true,
          note: `An identical loop was already pending; kept its schedule (next fire ${fireAtSpoken}). Re-arming is unnecessary.`,
        };
      }
      return {
        ok: true,
        fireAt: res.fireAt,
        fireAtSpoken,
        ...(res.replaced
          ? {
              replaced: wakeSummary(res.replaced),
              note: `Replaced a pending ${res.replaced.every !== undefined ? 'loop' : 'wake'} that was due ${spokenTime(res.replaced.fireAt, Date.now(), accountTimeZone())}; next fire is now ${fireAtSpoken}.`,
            }
          : {}),
      };
    });
  });

  // patch_wake_status — read the chat's pending self-wake without re-arming.
  app.post('/internal/wake/status', async (req) => {
    const { chatId } = parse(WakeCancelBody, req.body);
    const rec = daemon.wake.peek(chatId);
    return { ok: true, pending: rec ? wakeSummary(rec) : null };
  });

  // patch_cancel_wake — cancel the chat's pending self-wake (stop the loop).
  app.post('/internal/wake/cancel', async (req) => {
    const { chatId } = parse(WakeCancelBody, req.body);
    return { ok: true, cancelled: daemon.wakes.cancel(chatId) };
  });

  // patch_watch — start a durable, host-owned background task.
  app.post('/internal/watch', async (req) => {
    const {
      chatId,
      command,
      description,
      timeoutSec,
      checkInSec,
      wakeOnMatch,
      rerunOnReboot,
      cwd,
    } = parse(WatchStartBody, req.body);
    return logged({ tool: 'patch_watch', callerChatId: chatId }, () => {
      limit(`watch:${chatId}`);
      try {
        const rec = daemon.watches.start(chatId, {
          command,
          description,
          timeoutSec,
          ...(checkInSec !== undefined ? { checkInSec } : {}),
          ...(wakeOnMatch !== undefined ? { wakeOnMatch } : {}),
          ...(rerunOnReboot !== undefined ? { rerunOnReboot } : {}),
          ...(cwd !== undefined ? { cwd } : {}),
        });
        return { ok: true, taskId: rec.taskId };
      } catch (err) {
        throw chatFailure(err);
      }
    });
  });

  // patch_watch_list — every watch this chat has running or recently ended.
  app.get<{ Querystring: { chatId?: string } }>('/internal/watch', async (req) => {
    const chatId = req.query.chatId;
    if (!chatId) throw refuse(400, 'invalid_input', 'chatId is required');
    return { tasks: daemon.watches.list(chatId) };
  });

  // patch_watch_output — a task's combined stdout+stderr.
  app.get<{ Params: { taskId: string }; Querystring: { chatId?: string; tail?: string } }>(
    '/internal/watch/:taskId/output',
    async (req) => {
      const chatId = req.query.chatId;
      if (!chatId) throw refuse(400, 'invalid_input', 'chatId is required');
      const tail = req.query.tail !== undefined ? Number(req.query.tail) : undefined;
      if (tail !== undefined && (!Number.isInteger(tail) || tail < 0)) {
        throw refuse(400, 'invalid_input', 'tail must be a non-negative integer');
      }
      try {
        return { output: daemon.watch.output(chatId, req.params.taskId, tail) };
      } catch (err) {
        throw refuse(404, 'task_not_found', err);
      }
    },
  );

  // patch_watch_stop — kill a running task's process group outright.
  app.post<{ Params: { taskId: string } }>('/internal/watch/:taskId/stop', async (req) => {
    const { chatId } = parse(WatchStopBody, req.body);
    return { ok: true, stopped: daemon.watches.stop(chatId, req.params.taskId) };
  });

  // patch_set_timer / patch_update_timer / patch_cancel_timer / patch_list_timers.
  app.post('/internal/timers', async (req) => {
    const body = parse(TimerRequestBody, req.body);
    try {
      return { message: await deps.timers(body) };
    } catch (err) {
      throw refuse(409, 'timer_refused', err);
    }
  });

  // patch_job_*. The jobs live on the server; these routes are the agent's way to them.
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
  // patch_watch_webhook* — a job that belongs to the calling chat (spec/08 § Chat watches).
  const WATCH_DEFAULT_MESSAGE = 'A webhook you are watching fired.';
  app.post('/internal/webhook-watch', async (req) => {
    const body = parse(WebhookWatchBody, req.body);
    if (body.until !== undefined && body.for !== undefined) {
      throw refuse(400, 'invalid_input', 'give at most one of `until` and `for`');
    }
    let expiresAt: number | undefined;
    if (body.until !== undefined) {
      expiresAt = Date.parse(body.until);
      if (Number.isNaN(expiresAt))
        throw refuse(400, 'invalid_input', '`until` is not a valid ISO 8601 time');
    } else if (body.for !== undefined) {
      try {
        expiresAt = Date.now() + parseDelayMs(body.for);
      } catch (err) {
        throw refuse(400, 'invalid_input', (err as Error).message);
      }
    }
    if (expiresAt !== undefined && expiresAt <= Date.now()) {
      throw refuse(400, 'invalid_input', 'the watch would already have expired');
    }
    let secret: string | undefined;
    let trigger: JobCreateBody['trigger'];
    if (body.jobId !== undefined) {
      trigger = { type: 'tap', jobId: body.jobId };
    } else {
      secret = randomBytes(24).toString('hex');
      trigger = { type: 'webhook', scheme: 'bearer', secret };
    }
    const job = await jobCall('patch_watch_webhook', () =>
      deps.jobs.create({
        name: `Watch for ${body.chatId}`,
        trigger,
        ...(body.filter !== undefined ? { filter: body.filter } : {}),
        action: {
          type: 'message',
          chatId: body.chatId,
          prompt: body.message ?? WATCH_DEFAULT_MESSAGE,
          includePayload: true,
        },
        ownerChatId: body.chatId,
        ...(expiresAt !== undefined ? { expiresAt } : {}),
      }),
    );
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
        // Validate input before probing backend capability — a malformed limit is
        // a client error regardless of which store backs the route.
        const limitResult = parseRunsLimit(req.query?.limit);
        if (!limitResult.ok) throw refuse(400, 'invalid_input', limitResult.message);
        const store = deps.jobs as unknown as Record<string, unknown>;
        const read = store[key] as ((id: string, limit?: number) => Promise<unknown[]>) | undefined;
        if (typeof read !== 'function') {
          throw refuse(501, `${what} not supported by this jobs store`);
        }
        return {
          [what]: await jobCall(undefined, () =>
            read.call(store, req.params.id, limitResult.value),
          ),
        };
      },
    );
  }
}
