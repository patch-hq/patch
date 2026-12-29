// REST routes for job CRUD. JWT-authed (same scheme as other /api routes).
//
// Rate limiting follows spec/10-auth.md ## What's trusted vs untrusted:
//   line 151 "Webhook callers (Todoist) | Untrusted. Rate-limit ..."
//   line 152 "Phone/web clients | Trusted via server-issued credential."
// The READ routes here are reached only with a verified, non-revoked surface
// credential, i.e. by a trusted client, and a Jobs view polling its runs
// drawer legitimately exceeds a 30/min bucket — it was 429ing against itself.
// They are therefore not rate-limited. The MUTATING routes keep the 30/min
// per-IP bucket (`rl`); the untrusted webhook ingress routes keep theirs (see
// jobs/ingress-rate-limit.ts).

import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import { z } from 'zod';
import { NOT_FOUND_CODE, needsPerson } from '@patch/wire';
import rrulePkg from 'rrule';
import { describeRecurrence } from '@patch/wire';
import { JOB_ID_REGEX, jobTargetsChat, type ChatJobTick } from '@patch/wire/jobs';
import type { WireEvent } from '@patch/wire';
import type { Registry } from '../registry.js';
import type { Roster } from '../roster.js';
import type { HostLink } from '../host-link.js';
import { checkRegisteredHost, UNKNOWN_HOST_STATUS } from '../host-addressing.js';
import { ADDRESS_ID_REGEX, type AddressBook } from './webhook/addresses.js';
import { JobGateTestBody, WebhookAddressPatch } from '@patch/wire/jobs';
import { JobCreateBody, JobPatchBody, jobFires, type JobsInterface } from './types.js';
import type { OutsideAccess } from '@patch/wire/jobs';
import { isPerson } from '../caller/caller.js';
import { changedBy, lastShownTo, shownTo } from './outside-access.js';
import { JobLogs } from './logs.js';
import { JOB_LOG_MAX_LIMIT } from './logs.js';
import type { JobAlerts } from './alerts.js';
import { JobValidationError } from './validate.js';
import type { JobDispatcher } from './dispatcher.js';
import { limitOf } from './rules.js';
import { authed } from '../http/authed.js';

const { RRule } = rrulePkg;

/** Whose command it is, only the host of the chat that wrote it says. */
const CreateBody = JobCreateBody.omit({ commandChatId: true });
const PatchBody = JobPatchBody.omit({ commandChatId: true });
const GateTestBody = JobGateTestBody.pick({ gate: true });

export interface JobRoutesDeps {
  logger: Logger;
  registry: Registry;
  jobs: JobsInterface;
  /** The addresses webhook jobs listen on; absent in wiring with no job store. */
  addresses?: AddressBook;
  /** Grants or revokes full access for a job or subscription; false when there is none. */
  setOutsideAccess?: (id: string, access: OutsideAccess | null) => boolean;
  /** Used to validate `action.message.chatId` at create/patch time (DX-M3). */
  roster: Roster;
  /** Used by /api/jobs/:id/runs and /webhooks (DX-M4). */
  jobLogs?: JobLogs;
  /** Failed runs awaiting dismissal; absent = the alert routes are not served. */
  jobAlerts?: JobAlerts;
  /**
   * The concurrency gate's live counts for a job (spec/08 ## Concurrency).
   * Read on both the list and the single-job route so the Jobs view can
   * show a job's backlog per row without a request each. Absent in test wiring
   * that has no dispatcher; the counts are then simply not reported.
   */
  jobCounts?: (jobId: string) => { inFlight: number; queued: number };
  /**
   * Fires a job's action immediately, once, outside its normal trigger
   * (spec/08 ## Manual run). Powers `POST /api/jobs/:id/run`. Absent in test
   * wiring that has no dispatcher — the route then reports 503 rather than
   * silently no-op'ing.
   */
  dispatcher?: JobDispatcher;
  /**
   * The next two fire instants of a job's schedule (the second gives the
   * period), from the live scheduler. Powers `GET /api/chats/:chatId/jobs`.
   * Absent in wiring with no scheduler — the route then reports 503.
   */
  nextFires?: (job: import('./types.js').Job) => [Date | null, Date | null];
  /** Clock override for the manual-run payload timestamp (tests). */
  nowMs?: () => number;
  /**
   * Backs `POST /api/jobs/recurrence/translate` (spec/08 § Recurrence — the
   * job editor's natural-language schedule input): round-trips a
   * `patch.recurrence.translate.request` to the named host, the same way
   * `GET /api/models` round-trips `patch.models.request` (chat-routes.ts).
   * Absent in test wiring that has no host-link — the route then reports
   * 503 rather than hanging.
   */
  hostLink?: HostLink;
  /** Generates the request id for the translate round-trip. */
  idGenerator?: () => string;
  /** Override for tests — production default is 25s (the one-shot allows up to 20s). */
  recurrenceTranslateTimeoutMs?: number;
}

/**
 * Attach the gate's live counts to a job as it goes out. These are runtime
 * state, not part of the stored job — `JobPatchBody` is strict and would
 * refuse them coming back, so clients build explicit patch bodies.
 *
 * `disabledTools` and `commandChatId` stay here: an installed phone app reads a job strictly, and one
 * key it does not know would stop its editor opening the job.
 */
function withCounts(
  { disabledTools: _tools, commandChatId: _chat, ...job }: import('./types.js').Job,
  counts?: JobRoutesDeps['jobCounts'],
): import('./types.js').JobWithCounts {
  if (!counts) return job;
  return { ...job, ...counts(job.id) };
}

/**
 * A row of the LIST response: the job, its live counts, and its most recent
 * fire. The latest run is runtime state like the counts, and it rides on the
 * list rather than on `GET /api/jobs/:id` because the list is the one place
 * that needs it per row. The single-job response is spec'd as `JobWithCounts`
 * and `JobWithCounts` is `.strict()`, so it stays exactly that.
 */
function asListEntry(
  job: import('./types.js').Job,
  deps: JobRoutesDeps,
): import('./types.js').JobListEntry {
  const entry: import('./types.js').JobListEntry = { ...withCounts(job, deps.jobCounts) };
  const t = job.trigger;
  if (deps.nextFires && jobFires(job) && (t.type === 'cron' || t.type === 'recurrence')) {
    entry.nextFireAt = deps.nextFires(job)[0]?.getTime() ?? null;
  }
  if (!deps.jobLogs) return entry;
  const run = deps.jobLogs.readLatestRun(job.id);
  if (run === null) return { ...entry, latestRun: null };
  return {
    ...entry,
    latestRun: {
      ts: run.ts,
      status: run.status,
      ...(run.action?.chatId === undefined ? {} : { chatId: run.action.chatId }),
    },
  };
}

/** A `message` action must name a chat the roster has. */
async function validateActionChatId(
  data: { action?: unknown },
  roster: Pick<Roster, 'get'>,
): Promise<{ ok: true } | { ok: false; issue: z.ZodIssue }> {
  const action = data.action as { type?: string; chatId?: string } | undefined;
  if (!action || action.type !== 'message') return { ok: true };
  // A `message` action's `chatId` is already required to be a non-empty string by the body schema.
  /* v8 ignore next */
  if (typeof action.chatId !== 'string') return { ok: true };
  if (await roster.get(action.chatId)) return { ok: true };
  return {
    ok: false,
    issue: {
      code: z.ZodIssueCode.custom,
      path: ['action', 'chatId'],
      message: `action.chatId not found: ${action.chatId}`,
    },
  };
}

export function registerJobRoutes(app: FastifyInstance, deps: JobRoutesDeps): void {
  const rl = { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };

  // Failed dispatches and broken gates, shown in the sidebar until dismissed or
  // the job next runs successfully (alerts.ts).
  if (deps.jobAlerts) {
    const alerts = deps.jobAlerts;
    app.get(
      '/api/job-alerts',
      authed(deps.registry, async () => {
        return { alerts: alerts.list() };
      }),
    );
    app.delete(
      '/api/job-alerts/:jobId',
      authed<{ Params: { jobId: string } }>(deps.registry, async (req, reply) => {
        if (!alerts.dismiss(req.params.jobId))
          return reply.code(404).send({ error: 'no such alert' });
        return { ok: true };
      }),
    );
  }

  // The enabled scheduled jobs that re-prompt a chat, for its persistent job
  // bar. Only cron and recurrence triggers have a "next fire"; webhook, todoist
  // and follows jobs fire on events, so there is nothing to count down to.
  app.get(
    '/api/chats/:chatId/jobs',
    authed<{ Params: { chatId: string } }>(deps.registry, async (req, reply) => {
      if (!deps.nextFires) return reply.code(503).send({ error: 'no scheduler wired' });
      const jobs: ChatJobTick[] = [];
      for (const job of deps.jobs.list()) {
        if (!jobFires(job) || !jobTargetsChat(job, req.params.chatId)) continue;
        const t = job.trigger;
        if (t.type !== 'cron' && t.type !== 'recurrence') continue;
        const [next, after] = deps.nextFires(job);
        jobs.push({
          jobId: job.id,
          name: job.name,
          trigger: t.type,
          schedule: t.type === 'cron' ? t.expression : t.rrule,
          nextFireAt: next ? next.getTime() : null,
          periodMs: next && after ? after.getTime() - next.getTime() : null,
        });
      }
      return reply.code(200).send({ jobs });
    }),
  );

  // Addresses (spec/08 § Addresses): listed and edited here, created and removed
  // with the jobs that use them. A change applies to every job on the address.
  if (deps.addresses) {
    const book = deps.addresses;
    app.get(
      '/api/addresses',
      authed(deps.registry, async (_req, _reply, auth) => ({
        addresses: book.listAddresses().map((a) => shownTo(a, auth)),
      })),
    );
    app.get(
      '/api/addresses/:id',
      authed<{ Params: { id: string } }>(deps.registry, async (req, reply, auth) => {
        const a = ADDRESS_ID_REGEX.test(req.params.id) ? book.getAddress(req.params.id) : null;
        if (!a) return reply.code(404).send({ error: 'address not found' });
        return reply.code(200).send(shownTo(a, auth));
      }),
    );
    app.patch(
      '/api/addresses/:id',
      rl,
      authed<{ Params: { id: string } }>(deps.registry, async (req, reply, auth) => {
        if (!ADDRESS_ID_REGEX.test(req.params.id) || !book.getAddress(req.params.id)) {
          return reply.code(404).send({ error: 'address not found' });
        }
        const parsed = WebhookAddressPatch.safeParse(req.body);
        if (!parsed.success) {
          return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
        }
        try {
          const changed = book.patchAddress(req.params.id, parsed.data, changedBy(auth));
          return reply.code(200).send(shownTo(changed, auth));
        } catch (err) {
          if (err instanceof JobValidationError) {
            return reply.code(400).send({
              error: 'invalid body',
              issues: [
                { code: z.ZodIssueCode.custom, path: err.field.split('.'), message: err.message },
              ],
            });
          }
          throw err;
        }
      }),
    );
  }

  app.get(
    '/api/jobs',
    authed(deps.registry, async (req, reply) => {
      return reply.code(200).send({ jobs: deps.jobs.list().map((j) => asListEntry(j, deps)) });
    }),
  );

  app.get(
    '/api/jobs/:id',
    authed<{ Params: { id: string } }>(deps.registry, async (req, reply) => {
      const job = deps.jobs.get(req.params.id);
      if (!job) return reply.code(404).send({ error: 'job not found' });
      return reply.code(200).send(withCounts(job, deps.jobCounts));
    }),
  );

  app.post(
    '/api/jobs',
    rl,
    authed(deps.registry, async (req, reply, auth) => {
      const parsed = CreateBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
      }
      const chatGate = await validateActionChatId(parsed.data, deps.roster);
      if (!chatGate.ok) {
        return reply.code(400).send({ error: 'invalid body', issues: [chatGate.issue] });
      }
      let job;
      try {
        // The store is the single semantic gate (cron / JSONata) shared with the
        // host UDS surface — see jobs/validate.ts.
        job = deps.jobs.create(parsed.data, changedBy(auth));
      } catch (err) {
        if (err instanceof JobValidationError) {
          return reply.code(400).send({
            error: 'invalid body',
            issues: [
              {
                code: z.ZodIssueCode.custom,
                path: err.field.split('.'),
                message: err.message,
              },
            ],
          });
        }
        throw err;
      }
      deps.logger.info(
        { jobId: job.id, name: job.name, trigger: job.trigger.type, action: job.action.type },
        'jobs: created',
      );
      return reply.code(201).send(withCounts(job));
    }),
  );

  app.patch(
    '/api/jobs/:id',
    rl,
    authed<{ Params: { id: string } }>(deps.registry, async (req, reply, auth) => {
      if (!deps.jobs.get(req.params.id)) {
        return reply.code(404).send({ error: 'job not found' });
      }
      const parsed = PatchBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
      }
      const chatGate = await validateActionChatId(parsed.data, deps.roster);
      if (!chatGate.ok) {
        return reply.code(400).send({ error: 'invalid body', issues: [chatGate.issue] });
      }
      let job;
      try {
        job = deps.jobs.patch(req.params.id, parsed.data, changedBy(auth));
      } catch (err) {
        if (err instanceof JobValidationError) {
          return reply.code(400).send({
            error: 'invalid body',
            issues: [
              {
                code: z.ZodIssueCode.custom,
                path: err.field.split('.'),
                message: err.message,
              },
            ],
          });
        }
        throw err;
      }
      return reply.code(200).send(withCounts(job));
    }),
  );

  app.delete(
    '/api/jobs/:id',
    rl,
    authed<{ Params: { id: string } }>(deps.registry, async (req, reply) => {
      const ok = deps.jobs.delete(req.params.id);
      if (!ok) return reply.code(404).send({ error: 'job not found', code: NOT_FOUND_CODE });
      return reply.code(204).send();
    }),
  );

  app.post(
    '/api/jobs/:id/enable',
    rl,
    authed<{ Params: { id: string } }>(deps.registry, async (req, reply) => {
      if (!deps.jobs.get(req.params.id)) {
        return reply.code(404).send({ error: 'job not found' });
      }
      return reply.code(200).send(deps.jobs.enable(req.params.id));
    }),
  );

  app.post(
    '/api/jobs/:id/disable',
    rl,
    authed<{ Params: { id: string } }>(deps.registry, async (req, reply) => {
      if (!deps.jobs.get(req.params.id)) {
        return reply.code(404).send({ error: 'job not found' });
      }
      return reply.code(200).send(deps.jobs.disable(req.params.id));
    }),
  );

  // Manual run (spec/08 ## Manual run): fires the job's action once, right
  // now, for trying it out while building/editing without waiting for its
  // real trigger or enabling it first. Reuses the dispatcher's single firing
  // path — indistinguishable from a real fire once sent, except `trigger:
  // 'manual'` on the run entry the dispatcher itself writes.
  app.post(
    '/api/jobs/:id/run',
    rl,
    authed<{ Params: { id: string } }>(deps.registry, async (req, reply, auth) => {
      const saved = deps.jobs.get(req.params.id);
      if (!saved) return reply.code(404).send({ error: 'job not found' });
      // Optional `{ draft }`: a patch body fired in place of the saved job,
      // without saving it (spec/08 § Manual run). No body runs the saved job.
      let job = saved;
      const rawBody = req.body as { draft?: unknown } | undefined | null;
      if (rawBody && rawBody.draft !== undefined) {
        // The draft would run under the saved job's grant, which only a person's words may.
        if (saved.outsideAccess !== undefined && !isPerson(auth)) {
          return reply.code(403).send(needsPerson(`POST /api/jobs/${saved.id}/run with a draft`));
        }
        const parsed = PatchBody.safeParse(rawBody.draft);
        if (!parsed.success) {
          return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
        }
        const chatGate = await validateActionChatId(parsed.data, deps.roster);
        if (!chatGate.ok) {
          return reply.code(400).send({
            error: 'invalid body',
            issues: [chatGate.issue],
          });
        }
        try {
          job = deps.jobs.preview(saved.id, parsed.data);
        } catch (err) {
          if (err instanceof JobValidationError) {
            return reply.code(400).send({
              error: 'invalid body',
              issues: [
                { code: z.ZodIssueCode.custom, path: err.field.split('.'), message: err.message },
              ],
            });
          }
          throw err;
        }
      }
      if (!deps.dispatcher) return reply.code(503).send({ error: 'dispatcher not configured' });
      // Same payload shape a cron fire carries (spec/08 ## Manual run), so an
      // action's mustache template renders the same way it would from a real
      // cron tick. No filter evaluation and no `enabled` check — a manual run
      // is the user directly asking "do the action", not simulating an inbound
      // event a filter should judge, and testing before enabling is the point.
      const nowMs = deps.nowMs ?? ((): number => Date.now());
      const payload = { payload: { firedAt: new Date(nowMs()).toISOString() } };
      try {
        const result = await deps.dispatcher.dispatch(job, payload, 'manual');
        return reply.code(200).send({ status: result.status, fireId: result.id });
      } catch (err) {
        deps.logger.error(
          { jobId: job.id, err: (err as Error).message },
          'jobs: manual run dispatch threw',
        );
        return reply.code(502).send({ error: 'dispatch failed', message: (err as Error).message });
      }
    }),
  );

  // Try a check once, for a job that may not be saved (spec/08 § Gate). It is the same request and the
  // same reading of the answer a real fire gets, and it is open to exactly who may run a job draft: the
  // route table gives it the same scope as `POST /api/jobs/:id/run`. A host asks over its link instead
  // (rpc-bridge.ts), having held its chats to what each may write into a job. No run row, no action,
  // no fire budget.
  app.post(
    '/api/jobs/gate-test',
    rl,
    authed(deps.registry, async (req, reply) => {
      const parsed = GateTestBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
      }
      const { gate } = parsed.data;
      const unknownHost = checkRegisteredHost(deps.registry, gate.hostId);
      if (unknownHost) return reply.code(UNKNOWN_HOST_STATUS).send(unknownHost);
      if (!deps.dispatcher) return reply.code(503).send({ error: 'dispatcher not configured' });
      return reply.code(200).send(await deps.dispatcher.testGate(parsed.data));
    }),
  );

  app.put(
    '/api/jobs/:id/outside-access',
    rl,
    authed<{ Params: { id: string } }>(deps.registry, async (req, reply) => {
      const parsed = z.object({ full: z.boolean() }).strict().safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
      }
      if (!deps.setOutsideAccess?.(req.params.id, parsed.data.full ? 'granted' : null)) {
        return reply.code(404).send({ error: 'job not found' });
      }
      return reply.code(200).send({ full: parsed.data.full });
    }),
  );

  // Group 10 MAJOR (DX-M4): job runs + webhook ingress logs.
  app.get(
    '/api/jobs/:id/runs',
    authed<{ Params: { id: string }; Querystring: { limit?: string } }>(
      deps.registry,
      async (req, reply) => {
        if (!JOB_ID_REGEX.test(req.params.id)) {
          return reply.code(400).send({ error: 'invalid jobId' });
        }
        // Existence check: a deleted/never-existed job must 404, consistent with
        // the sibling GET/PATCH/DELETE/enable routes above — a client must not
        // mistake a nonexistent job for an empty-but-real one (TH1 H1-d2-3).
        if (!deps.jobs.get(req.params.id)) {
          return reply.code(404).send({ error: 'job not found' });
        }
        if (!deps.jobLogs) return reply.code(503).send({ error: 'job logs not configured' });
        const rawLimit = req.query?.limit;
        const limit = rawLimit
          ? Math.min(JOB_LOG_MAX_LIMIT, Math.max(1, Number(rawLimit) || 50))
          : 50;
        return reply.code(200).send({ runs: deps.jobLogs.readRuns(req.params.id, limit) });
      },
    ),
  );

  app.get(
    '/api/jobs/:id/webhooks',
    authed<{ Params: { id: string }; Querystring: { limit?: string } }>(
      deps.registry,
      async (req, reply, auth) => {
        if (!JOB_ID_REGEX.test(req.params.id)) {
          return reply.code(400).send({ error: 'invalid jobId' });
        }
        // Existence check: a deleted/never-existed job must 404, consistent with
        // the sibling GET/PATCH/DELETE/enable routes above — a client must not
        // mistake a nonexistent job for an empty-but-real one (TH1 H1-d2-3).
        if (!deps.jobs.get(req.params.id)) {
          return reply.code(404).send({ error: 'job not found' });
        }
        if (!deps.jobLogs) return reply.code(503).send({ error: 'job logs not configured' });
        const rawLimit = req.query?.limit;
        const limit = rawLimit
          ? Math.min(JOB_LOG_MAX_LIMIT, Math.max(1, Number(rawLimit) || 50))
          : 50;
        const t = deps.jobs.get(req.params.id)?.trigger;
        // The last request belongs to the address the job listens on.
        const last =
          t?.type === 'webhook' && t.address !== undefined
            ? lastShownTo(
                deps.jobLogs.readLast(t.address),
                deps.addresses?.getAddress(t.address) ?? null,
                auth,
              )
            : {};
        return reply
          .code(200)
          .send({ webhooks: deps.jobLogs.readWebhooks(req.params.id, limit), last });
      },
    ),
  );

  // The concurrency gate's queue for one job (spec/08 ## Concurrency), listed
  // rather than counted: `GET /api/jobs/:id` already reports the two numbers,
  // and a job sitting on a backlog needs to show WHAT is waiting.
  app.get(
    '/api/jobs/:id/queue',
    authed<{ Params: { id: string } }>(deps.registry, async (req, reply) => {
      if (!JOB_ID_REGEX.test(req.params.id)) {
        return reply.code(400).send({ error: 'invalid jobId' });
      }
      // Existence check: a deleted/never-existed job must 404, consistent with
      // the sibling GET/PATCH/DELETE/enable routes above — a client must not
      // mistake a nonexistent job for an empty-but-real one (TH1 H1-d2-3).
      const job = deps.jobs.get(req.params.id);
      if (!job) {
        return reply.code(404).send({ error: 'job not found' });
      }
      if (!deps.dispatcher) return reply.code(503).send({ error: 'dispatcher not configured' });
      const view = deps.dispatcher.queue(req.params.id);
      return reply.code(200).send({
        concurrency: limitOf(job) ?? null,
        inFlight: view.inFlight,
        queued: view.queued,
        queuedTotal: view.queuedTotal,
      });
    }),
  );

  // ---- POST /api/jobs/recurrence/translate ----
  // The recurrence trigger's natural-language schedule input (spec/08
  // § Recurrence): round-trips `patch.recurrence.translate.request` to the
  // named host, exactly as `GET /api/models` round-trips
  // `patch.models.request` (chat-routes.ts) — pending-map + timeout, no
  // second implementation of that pattern.
  const RECURRENCE_TRANSLATE_TIMEOUT_MS = deps.recurrenceTranslateTimeoutMs ?? 25_000;
  const recurrenceTranslatePending = new Map<
    string,
    {
      resolve: (ev: Extract<WireEvent, { type: 'patch.recurrence.translate.response' }>) => void;
      timeout: NodeJS.Timeout;
    }
  >();
  if (deps.hostLink) {
    deps.hostLink.onEvent((event: WireEvent) => {
      if (event.type !== 'patch.recurrence.translate.response') return;
      const waiter = recurrenceTranslatePending.get(event.requestId);
      if (!waiter) return;
      recurrenceTranslatePending.delete(event.requestId);
      clearTimeout(waiter.timeout);
      waiter.resolve(event);
    });
  }
  const RecurrenceTranslateBody = z
    .object({ hostId: z.string().min(1), phrase: z.string().min(1) })
    .strict();
  app.post(
    '/api/jobs/recurrence/translate',
    authed(deps.registry, async (req, reply) => {
      const parsed = RecurrenceTranslateBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
      }
      const { hostId, phrase } = parsed.data;
      const unknownHost = checkRegisteredHost(deps.registry, hostId);
      if (unknownHost) {
        return reply.code(UNKNOWN_HOST_STATUS).send(unknownHost);
      }
      const hostLink = deps.hostLink;
      const idGenerator = deps.idGenerator;
      if (!hostLink || !idGenerator) {
        return reply.code(503).send({ error: 'host-link not configured' });
      }
      const requestId = idGenerator();
      const result = await new Promise<
        Extract<WireEvent, { type: 'patch.recurrence.translate.response' }> | 'timeout'
      >((resolveP) => {
        const timeout = setTimeout(() => {
          recurrenceTranslatePending.delete(requestId);
          resolveP('timeout');
        }, RECURRENCE_TRANSLATE_TIMEOUT_MS);
        recurrenceTranslatePending.set(requestId, { resolve: resolveP, timeout });
        hostLink.send(hostId, {
          type: 'patch.recurrence.translate.request',
          requestId,
          hostId,
          phrase,
        });
      });
      if (result === 'timeout') {
        return reply.code(504).send({ error: 'daemon_timeout' });
      }
      if (!result.ok) {
        return reply.code(422).send({
          error: 'translation_failed',
          message: result.error ?? 'could not translate that phrase',
        });
      }
      const rrule = result.rrule;
      if (rrule === undefined) {
        // Defensive: PatchRecurrenceTranslateResponseEvent's contract is that
        // ok:true always carries rrule — unreachable given the host's own
        // implementation (recurrenceTranslate.ts / handleRecurrenceTranslateRequest).
        /* v8 ignore next 3 */
        return reply.code(502).send({ error: 'host returned no rrule' });
      }
      // NO FALLBACK: re-validate AND re-describe whatever the host claims —
      // never trust a model's raw output as a saved schedule. Either check
      // failing is a translation failure, not a job the user never actually
      // confirmed in plain English (spec/08 § Recurrence).
      try {
        RRule.fromString(rrule);
      } catch (err) {
        return reply.code(422).send({
          error: 'translation_failed',
          message: `model produced an invalid RRULE: ${(err as Error).message}`,
        });
      }
      const description = describeRecurrence(rrule);
      if (description === '') {
        return reply.code(422).send({
          error: 'translation_failed',
          message: 'could not confirm that schedule in plain English — try rephrasing',
        });
      }
      return reply.code(200).send({ rrule, description });
    }),
  );
}
