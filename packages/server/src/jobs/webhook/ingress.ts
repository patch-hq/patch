// Webhook ingress: `/api/webhooks/:jobId` for one job, and `/api/webhooks/shared`
// (also answering at the old `/api/webhooks/todoist`, which senders registered
// before it was generic still use) for several jobs listening to one sender.
//
// Each job decides for itself whether a request is genuine (its check), so one
// request on the shared URL can fire every job whose check it passes.
// Nothing is let through that cannot be shown genuine.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import { WebhookTrigger, type WebhookLastRequest } from '@patch/wire/jobs';
import { clientIp } from '../../client-ip.js';
import { evaluateFilter, filterContext, FilterError } from '../filter.js';
import { digestPayload, JOB_ID_REGEX, type JobLogs } from '../logs.js';
import { ingressRateLimit } from '../ingress-rate-limit.js';
import type { JobDispatcher } from '../dispatcher.js';
import { jobFires, jobInertReason } from '../types.js';
import type { Job, JobsInterface } from '../types.js';
import { verifyCheck, type Verdict } from './check.js';
import { echoReply, offeredSecret, type HandshakeReply } from './handshake.js';
import { lastRequest, visibleHeaders } from './last.js';
import type { WebhookRequest } from './source.js';

export interface WebhookIngressDeps {
  jobs: JobsInterface;
  dispatcher: JobDispatcher;
  logs: JobLogs;
  logger: Logger;
  nowMs?: () => number;
}

export const WEBHOOK_BODY_LIMIT = 25 * 1024 * 1024;

type HookJob = Job & { trigger: WebhookTrigger };
const isHook = (job: Job): job is HookJob => job.trigger.type === 'webhook';

type Screened =
  | { kind: 'rejected'; verdict: Verdict }
  | { kind: 'saved' }
  | { kind: 'accepted'; reply?: HandshakeReply };

interface Outcome {
  jobId: string;
  status: string;
  fireId?: string;
}

function rawBodyOf(req: FastifyRequest): Buffer {
  return (req as unknown as { rawBody?: Buffer }).rawBody ?? Buffer.alloc(0);
}

function requestOf(req: FastifyRequest): WebhookRequest {
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (v !== undefined) headers[k] = Array.isArray(v) ? v.join(', ') : v;
  }
  const query: Record<string, string> = {};
  for (const [k, v] of Object.entries((req.query ?? {}) as Record<string, unknown>)) {
    if (typeof v === 'string') query[k] = v;
  }
  return {
    method: req.method,
    url: `${req.protocol}://${req.host}${req.url}`,
    headers,
    query,
    body: req.body,
    raw: rawBodyOf(req),
  };
}

export function registerWebhookRoutes(app: FastifyInstance, deps: WebhookIngressDeps): void {
  const nowMs = deps.nowMs ?? ((): number => Date.now());

  /** Check one job's proof, and answer a handshake before any filter or action. */
  function screen(job: HookJob, req: WebhookRequest): Screened {
    const t = job.trigger;
    const offered = offeredSecret(t.handshake, t.secret, req);
    if (offered !== undefined) {
      deps.jobs.patch(job.id, { trigger: { ...t, secret: offered } });
      return { kind: 'saved' };
    }
    const verdict = verifyCheck(t.check, t.secret, req, nowMs());
    if (!verdict.ok) return { kind: 'rejected', verdict };
    const reply = echoReply(t.handshake, req);
    return reply ? { kind: 'accepted', reply } : { kind: 'accepted' };
  }

  /** The latest rejection, kept for the editor: one small overwritten file, safe against an anonymous caller. */
  function keepRejection(job: HookJob, req: WebhookRequest, verdict: Verdict): void {
    deps.logs.writeLast(
      job.id,
      'rejected',
      lastRequest(job.trigger.check, req, nowMs(), { verdict }),
    );
  }

  /** A rejection on the job's own URL, which only its owner knows, is also logged. */
  function refuse(job: HookJob, req: WebhookRequest, verdict: Verdict): void {
    deps.logs.appendWebhook({
      ts: nowMs(),
      jobId: job.id,
      signature: 'fail',
      check: job.trigger.check.type,
      filter: 'n/a',
      status: 401,
      error: verdict.ok
        ? 'rejected'
        : `${verdict.rejection.code} ${verdict.rejection.field ?? ''}`.trim(),
    });
    keepRejection(job, req, verdict);
  }

  function note(
    job: HookJob,
    req: WebhookRequest,
    handled: NonNullable<WebhookLastRequest['handled']>,
  ): void {
    deps.logs.writeLast(
      job.id,
      'received',
      lastRequest(job.trigger.check, req, nowMs(), { handled }),
    );
  }

  /** Filter and dispatch one job's action for a request it accepted. */
  async function run(job: HookJob, req: WebhookRequest): Promise<Outcome> {
    const jobId = job.id;
    const check = job.trigger.check.type;
    const signature = check === 'none' ? 'none' : 'ok';
    const payload = filterContext(
      nowMs(),
      req.body,
      visibleHeaders(job.trigger.check, req.headers),
    );
    const base = { ts: nowMs(), jobId, signature, check } as const;
    let passed: boolean;
    try {
      passed = await evaluateFilter(job.filter, payload);
    } catch (err) {
      const message = err instanceof FilterError ? err.message : String(err);
      deps.logs.appendWebhook({ ...base, filter: 'error', status: 200, error: message });
      deps.logs.appendRun({
        ts: nowMs(),
        jobId,
        status: 'filter-error',
        trigger: 'webhook',
        payloadDigest: digestPayload(payload),
        error: message,
      });
      deps.logger.error({ jobId, err: message }, 'webhook: filter error, fail-closed (no run)');
      note(job, req, 'error');
      return { jobId, status: 'filter-error' };
    }
    if (!passed) {
      deps.logs.appendWebhook({ ...base, filter: 'reject', status: 200 });
      note(job, req, 'filtered-out');
      return { jobId, status: 'filter-rejected' };
    }
    try {
      // The dispatcher owns the run entry from here: it knows whether the
      // addressed host took the fire.
      const result = deps.dispatcher.dispatch(job, payload, 'webhook');
      deps.logs.appendWebhook({ ...base, filter: 'pass', status: 200 });
      note(job, req, 'fired');
      return { jobId, status: result.status, fireId: result.id };
    } catch (err) {
      // A job that cannot be dispatched (a broken prompt template) is the
      // owner's to fix; the sender gets 200 so it does not retry for ever.
      const message = (err as Error).message;
      deps.logger.error({ jobId, err: message }, 'webhook: dispatch threw');
      deps.logs.appendWebhook({ ...base, filter: 'pass', status: 200, error: message });
      deps.logs.appendRun({
        ts: nowMs(),
        jobId,
        status: 'dispatch-error',
        trigger: 'webhook',
        payloadDigest: digestPayload(payload),
        error: message,
      });
      note(job, req, 'error');
      return { jobId, status: 'dispatch-error' };
    }
  }

  function sendHandshake(reply: FastifyReply, h: HandshakeReply): FastifyReply {
    return reply.code(200).header('content-type', h.contentType).send(h.body);
  }

  // Parsers are scoped here so other routes keep Fastify's own. The raw bytes
  // are kept because a signature covers them, not what they parse to.
  void app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    const keepRaw = (req: FastifyRequest, buf: Buffer): void => {
      (req as unknown as { rawBody: Buffer }).rawBody = buf;
    };
    scope.addContentTypeParser(
      /^application\/(?:[\w.-]+\+)?json\b/i,
      { parseAs: 'buffer' },
      (req, body, done) => {
        const buf = body as Buffer;
        keepRaw(req, buf);
        if (buf.length === 0) return done(null, {});
        try {
          done(null, JSON.parse(buf.toString('utf8')));
        } catch {
          const err = new Error('malformed json') as Error & { statusCode?: number };
          err.statusCode = 400;
          done(err, undefined);
        }
      },
    );
    scope.addContentTypeParser(
      'application/x-www-form-urlencoded',
      { parseAs: 'buffer' },
      (req, body, done) => {
        keepRaw(req, body as Buffer);
        done(null, Object.fromEntries(new URLSearchParams((body as Buffer).toString('utf8'))));
      },
    );
    scope.addContentTypeParser('*', { parseAs: 'buffer' }, (req, body, done) => {
      keepRaw(req, body as Buffer);
      done(null, (body as Buffer).toString('utf8'));
    });

    const methods = ['GET', 'HEAD', 'POST'] as const;
    const rateLimit = ingressRateLimit({
      jobs: deps.jobs,
      logs: deps.logs,
      logger: deps.logger,
      nowMs,
      checkOf: (job) => (isHook(job) ? job.trigger.check.type : 'none'),
    });

    scope.route<{ Params: { jobId: string } }>({
      method: [...methods],
      url: '/api/webhooks/:jobId',
      bodyLimit: WEBHOOK_BODY_LIMIT,
      config: { rateLimit },
      handler: async (req, reply) => {
        const jobId = req.params.jobId;
        // Refuse a malformed id before any filesystem touch: it names a log file.
        if (!JOB_ID_REGEX.test(jobId)) return reply.code(400).send({ error: 'invalid jobId' });
        const job = deps.jobs.get(jobId);
        if (!job || !isHook(job)) {
          // No per-job log line: an unknown id has no job, and writing one would
          // let an unauthenticated caller grow the data dir.
          deps.logger.warn({ jobId, ip: clientIp(req) }, 'webhook: refused, no such webhook job');
          return reply.code(404).send({ error: 'job not found' });
        }
        const inert = jobInertReason(job);
        if (inert) {
          deps.logs.appendWebhook({
            ts: nowMs(),
            jobId,
            signature: 'none',
            check: job.trigger.check.type,
            filter: 'n/a',
            status: 503,
            error: `job ${inert}`,
          });
          return reply.code(503).send({ error: `job ${inert}` });
        }
        const wreq = requestOf(req);
        const screened = screen(job, wreq);
        if (screened.kind === 'rejected') {
          refuse(job, wreq, screened.verdict);
          deps.logger.warn({ jobId, verdict: screened.verdict }, 'webhook: rejected');
          return reply.code(401).send({ error: 'rejected' });
        }
        if (screened.kind === 'saved') {
          note(job, wreq, 'handshake');
          return reply.code(200).send({ status: 'handshake' });
        }
        if (screened.reply) {
          note(job, wreq, 'handshake');
          return sendHandshake(reply, screened.reply);
        }
        const out = await run(job, wreq);
        return reply
          .code(200)
          .send({ status: out.status, ...(out.fireId ? { fireId: out.fireId } : {}) });
      },
    });

    // One URL for a sender that has room for only one: every shared job whose
    // check the request passes is offered it.
    scope.route({
      method: [...methods],
      url: '/api/webhooks/shared',
      bodyLimit: WEBHOOK_BODY_LIMIT,
      config: { rateLimit },
      handler: sharedHandler,
    });
    scope.route({
      method: [...methods],
      url: '/api/webhooks/todoist',
      bodyLimit: WEBHOOK_BODY_LIMIT,
      config: { rateLimit },
      handler: sharedHandler,
    });
  });

  async function sharedHandler(req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
    const hooks = deps.jobs
      .list()
      .filter((j): j is HookJob => isHook(j) && j.trigger.shared === true && jobFires(j));
    if (hooks.length === 0) {
      deps.logger.error({ ip: clientIp(req) }, 'webhook: shared URL used, no job listens on it');
      return reply.code(503).send({ error: 'no shared webhook job' });
    }
    const wreq = requestOf(req);
    const screened = hooks.map((job) => ({ job, s: screen(job, wreq) }));
    const accepted = screened.filter((x) => x.s.kind === 'accepted' || x.s.kind === 'saved');
    if (accepted.length === 0) {
      for (const { job, s } of screened) {
        if (s.kind === 'rejected') keepRejection(job, wreq, s.verdict);
      }
      deps.logger.warn({ ip: clientIp(req) }, 'webhook (shared): no job accepted the request');
      return reply.code(401).send({ error: 'rejected' });
    }
    const results: Outcome[] = [];
    let handshake: HandshakeReply | undefined;
    for (const { job, s } of accepted) {
      if (s.kind === 'saved') {
        note(job, wreq, 'handshake');
        results.push({ jobId: job.id, status: 'handshake' });
      } else if (s.kind === 'accepted' && s.reply) {
        note(job, wreq, 'handshake');
        handshake ??= s.reply;
      } else {
        results.push(await run(job, wreq));
      }
    }
    return handshake ? sendHandshake(reply, handshake) : reply.code(200).send({ results });
  }
}
