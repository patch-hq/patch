// Webhook ingress: `/api/webhooks/:addressId`. The address decides whether a
// request is genuine (its check, once); every enabled job on it then decides
// for itself, by its own conditions, whether it takes the event.
// Nothing is let through that cannot be shown genuine.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import { WebhookTrigger, type WebhookLastRequest } from '@patch/wire/jobs';
import { clientIp } from '../../client-ip.js';
import { evaluateFilter, filterContext, FilterError } from '../filter.js';
import { digestPayload, type JobLogs } from '../logs.js';
import { ADDRESS_ID_REGEX, type AddressBook } from './addresses.js';
import { ingressRateLimit } from '../ingress-rate-limit.js';
import type { JobDispatcher } from '../dispatcher.js';
import { jobFires, jobInertReason } from '../types.js';
import type { WebhookAddress } from '@patch/wire/jobs';
import type { Job, JobsInterface } from '../types.js';
import { verifyCheck, type Verdict } from './check.js';
import { echoReply, offeredSecret, type HandshakeReply } from './handshake.js';
import { lastRequest, visibleHeaders } from './last.js';
import type { WebhookRequest } from './source.js';

export interface WebhookIngressDeps {
  jobs: JobsInterface & AddressBook;
  dispatcher: JobDispatcher;
  logs: JobLogs;
  logger: Logger;
  nowMs?: () => number;
}

export const WEBHOOK_BODY_LIMIT = 25 * 1024 * 1024;

type HookJob = Job & { trigger: WebhookTrigger };

interface Outcome {
  jobId: string;
  status: string;
  fireId?: string;
}

type Handled = NonNullable<WebhookLastRequest['handled']>;

/** The one word an address's last request shows when several jobs each did something with it. */
function summarise(handled: Handled[]): Handled {
  for (const h of ['fired', 'error', 'filtered-out'] as const) if (handled.includes(h)) return h;
  return 'filtered-out';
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

  /** The latest rejection, kept for the editor: one small overwritten file, safe against an anonymous caller. */
  function keepRejection(address: WebhookAddress, req: WebhookRequest, verdict: Verdict): void {
    deps.logs.writeLast(
      address.id,
      'rejected',
      lastRequest(address.check, req, nowMs(), { verdict }),
    );
  }

  function note(address: WebhookAddress, req: WebhookRequest, handled: Handled): void {
    deps.logs.writeLast(
      address.id,
      'received',
      lastRequest(address.check, req, nowMs(), { handled }),
    );
  }

  /** Filter and dispatch one job's action for a request its address accepted. */
  async function run(
    job: HookJob,
    address: WebhookAddress,
    req: WebhookRequest,
  ): Promise<{ outcome: Outcome; handled: Handled }> {
    const jobId = job.id;
    const check = address.check.type;
    const signature = check === 'none' ? 'none' : 'ok';
    const payload = filterContext(nowMs(), req.body, visibleHeaders(address.check, req.headers));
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
      return { outcome: { jobId, status: 'filter-error' }, handled: 'error' };
    }
    if (!passed) {
      deps.logs.appendWebhook({ ...base, filter: 'reject', status: 200 });
      return { outcome: { jobId, status: 'filter-rejected' }, handled: 'filtered-out' };
    }
    try {
      // The dispatcher owns the run entry from here: it knows whether the
      // addressed host took the fire.
      const result = deps.dispatcher.dispatch(job, payload, 'webhook');
      deps.logs.appendWebhook({ ...base, filter: 'pass', status: 200 });
      return { outcome: { jobId, status: result.status, fireId: result.id }, handled: 'fired' };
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
      return { outcome: { jobId, status: 'dispatch-error' }, handled: 'error' };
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

    const rateLimit = ingressRateLimit({ logger: deps.logger });

    scope.route<{ Params: { addressId: string } }>({
      method: ['GET', 'HEAD', 'POST'],
      url: '/api/webhooks/:addressId',
      bodyLimit: WEBHOOK_BODY_LIMIT,
      config: { rateLimit },
      handler: async (req, reply) => {
        const addressId = req.params.addressId;
        // Refuse a malformed id before any filesystem touch: it names a file.
        if (!ADDRESS_ID_REGEX.test(addressId)) {
          return reply.code(400).send({ error: 'invalid address' });
        }
        const address = deps.jobs.getAddress(addressId);
        if (!address) {
          // Nothing is written for an unknown id: an anonymous caller must not grow the data dir.
          deps.logger.warn({ addressId, ip: clientIp(req) }, 'webhook: refused, no such address');
          return reply.code(404).send({ error: 'address not found' });
        }
        const jobs = deps.jobs
          .jobsOnAddress(addressId)
          .filter((j): j is HookJob => j.trigger.type === 'webhook' && jobFires(j));
        if (jobs.length === 0) {
          // Say why when every job on the address is off for the same reason.
          const reasons = new Set(deps.jobs.jobsOnAddress(addressId).map((j) => jobInertReason(j)));
          const only = reasons.size === 1 ? [...reasons][0] : undefined;
          deps.logger.warn(
            { addressId, reasons: [...reasons] },
            'webhook: no enabled job on address',
          );
          return reply
            .code(503)
            .send({ error: only ? `job ${only}` : 'no enabled job on this address' });
        }
        const wreq = requestOf(req);
        // A handshake that hands over the secret is taken before the check, which has nothing to check with yet.
        const offered = offeredSecret(address.handshake, address.secret, wreq);
        if (offered !== undefined) {
          deps.jobs.patchAddress(addressId, { secret: offered });
          note(address, wreq, 'handshake');
          return reply.code(200).send({ status: 'handshake' });
        }
        const verdict = verifyCheck(address.check, address.secret, wreq, nowMs());
        if (!verdict.ok) {
          keepRejection(address, wreq, verdict);
          deps.logger.warn({ addressId, verdict }, 'webhook: rejected');
          return reply.code(401).send({ error: 'rejected' });
        }
        const handshake = echoReply(address.handshake, wreq);
        if (handshake) {
          note(address, wreq, 'handshake');
          return sendHandshake(reply, handshake);
        }
        const results: Outcome[] = [];
        const handled: Handled[] = [];
        for (const job of jobs) {
          const r = await run(job, address, wreq);
          results.push(r.outcome);
          handled.push(r.handled);
        }
        note(address, wreq, summarise(handled));
        const only = results.length === 1 ? results[0] : undefined;
        return reply.code(200).send({
          results,
          ...(only ? { status: only.status, ...(only.fireId ? { fireId: only.fireId } : {}) } : {}),
        });
      },
    });
  });
}
