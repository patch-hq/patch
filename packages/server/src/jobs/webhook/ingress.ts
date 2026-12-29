// Webhook ingress: `/api/webhooks/:addressId`. The address decides whether a
// request is genuine (its check, once); every enabled job on it then decides
// for itself, by its own conditions, whether it takes the event.
// Nothing is let through that cannot be shown genuine.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import { DEFAULT_FIRE_BUDGET, WebhookTrigger, type WebhookLastRequest } from '@patch/wire/jobs';
import { evaluateFilter, FilterError } from '../filter.js';
import { digestPayload, type JobLogs } from '../logs.js';
import { ADDRESS_ID_REGEX, type AddressBook } from './addresses.js';
import { ingressRateLimit } from '../ingress-rate-limit.js';
import type { JobDispatcher } from '../dispatcher.js';
import type { SubscriptionDelivery } from './delivery.js';
import type { Subscription } from './subscriptions.js';
import { jobFires } from '../types.js';
import type {
  WebhookAddress,
  WebhookReached,
  WebhookRejection,
  WebhookRequestOutcome,
  WebhookSignatureDetail,
} from '@patch/wire/jobs';
import type { Job, JobsInterface } from '../types.js';
import { refusedUnread, verifyCheck, type Refusal } from './check.js';
import { deliveryOf } from './deliveries.js';
import { echoReply, offeredSecret, type HandshakeReply } from './handshake.js';
import { lastRequest, requestView } from './last.js';
import { masker, maskedRequest, withoutProof } from './redact.js';
import { MASK, type RequestLog } from './requests.js';
import type { WebhookRequest } from './source.js';

export interface WebhookIngressDeps {
  jobs: JobsInterface & AddressBook;
  dispatcher: JobDispatcher;
  /** Delivers a matching request to the chat that subscribed to it. */
  delivery: SubscriptionDelivery;
  /** A chat's subscriptions are delivered only while it is on this list. */
  logs: JobLogs;
  /** Every request is written here, accepted or not. */
  requests: RequestLog;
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

/** The statuses of a job whose filter did not pass: the request did not reach it. */
const NOT_REACHED = new Set(['filter-rejected', 'filter-error']);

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

  /** Write a request to the log; a log that cannot be written is said so, never skipped. */
  function logRequest(
    addressId: string,
    { method, headers, raw }: WebhookRequest,
    at: number,
    outcome: WebhookRequestOutcome,
    said: {
      rejected?: WebhookRejection;
      signature?: WebhookSignatureDetail;
      reached?: WebhookReached[];
    } = {},
  ): void {
    try {
      deps.requests.append({
        addressId,
        at,
        outcome,
        reached: [],
        ...said,
        method,
        headers,
        raw,
      });
    } catch (err) {
      deps.logger.error(
        { addressId, err: (err as Error).message },
        'webhook: could not write the request log',
      );
    }
  }

  /**
   * Answer a request that is not taken. `kept` is what is shown of it, in the log and as the address's latest
   * rejection: one small overwritten file, safe against an anonymous caller.
   */
  function refuse(
    reply: FastifyReply,
    address: WebhookAddress,
    kept: WebhookRequest,
    mask: (text: string) => string,
    { rejection, signature: compared }: Refusal,
  ): FastifyReply {
    const signature = compared && { ...compared, signedText: mask(compared.signedText) };
    const detail = signature ? { signature } : {};
    const at = nowMs();
    const verdict = { ok: false as const, rejection, ...detail };
    deps.logs.writeLast(address.id, 'rejected', lastRequest(kept, at, { verdict }));
    logRequest(address.id, kept, at, 'rejected', { rejected: rejection, ...detail });
    deps.logger.warn({ addressId: address.id, rejection }, 'webhook: rejected');
    return reply.send({ error: 'rejected' });
  }

  /** The secrets that prove a request now: one just replaced keeps working for the overlap the user asked for. */
  const secretsNow = ({ secret, previousSecret: prev }: WebhookAddress): string[] =>
    [secret, prev && prev.until > nowMs() ? prev.secret : undefined].filter((s) => s !== undefined);

  function note(address: WebhookAddress, req: WebhookRequest, handled: Handled): void {
    deps.logs.writeLast(address.id, 'received', lastRequest(req, nowMs(), { handled }));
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
    const base0 = requestView(address, nowMs(), req);
    // A job on a group is told which address the request came to (spec/08 § Webhook groups).
    // `webhook` sits beside `payload`, not inside it: a body is not always an object.
    const payload =
      job.trigger.group !== undefined
        ? { ...base0, webhook: { id: address.id, name: address.name } }
        : base0;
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
      // A warning, not an error: a bad filter is the job owner's to fix (the run log shows it), and an
      // error line is filed as a bug in Patch.
      deps.logger.warn({ jobId, err: message }, 'webhook: filter error, fail-closed (no run)');
      return { outcome: { jobId, status: 'filter-error' }, handled: 'error' };
    }
    if (!passed) {
      deps.logs.appendWebhook({ ...base, filter: 'reject', status: 200 });
      return { outcome: { jobId, status: 'filter-rejected' }, handled: 'filtered-out' };
    }
    try {
      // The dispatcher owns the run entry from here: it knows whether the
      // addressed host took the fire.
      const result = await deps.dispatcher.dispatch(job, payload, 'webhook');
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

  /** Filter one chat's subscription and deliver the request to its chat. */
  async function deliver(
    sub: Subscription,
    address: WebhookAddress,
    req: WebhookRequest,
  ): Promise<{ outcome: Outcome; handled: Handled }> {
    // The delivery names the sender, as a group's jobs are told which address a request came to.
    const payload = {
      ...requestView(address, nowMs(), req),
      webhook: { id: address.id, name: address.name },
    };
    let passed: boolean;
    try {
      passed = await evaluateFilter(sub.filter, payload);
    } catch (err) {
      const message = err instanceof FilterError ? err.message : String(err);
      deps.logger.warn(
        { subscription: sub.id, err: message },
        'webhook: filter error, fail-closed (not delivered)',
      );
      return { outcome: { jobId: sub.id, status: 'filter-error' }, handled: 'error' };
    }
    if (!passed)
      return { outcome: { jobId: sub.id, status: 'filter-rejected' }, handled: 'filtered-out' };
    const budget = deps.jobs.subscriptions.spend(sub.id);
    // Ended while this request was being read: by the request that passed the budget, or its chat.
    if (budget === 'gone')
      return { outcome: { jobId: sub.id, status: 'budget-reached' }, handled: 'error' };
    if (budget === 'over') {
      // Ended first, so requests already on their way in are told nothing twice.
      deps.jobs.unsubscribe(sub.id);
      deps.logger.error(
        { subscription: sub.id, chatId: sub.chatId, budget: DEFAULT_FIRE_BUDGET },
        'webhook: fire budget reached, subscription ended',
      );
      const kind = sub.expiresAt === undefined ? 'subscription' : 'watch';
      await deps.delivery.tell(
        sub,
        `Your ${kind} "${sub.line}" has ended: fire budget reached. It delivered ${DEFAULT_FIRE_BUDGET} requests in the last hour and another arrived. Subscribe again, with a narrower filter, if that many is not wanted.`,
      );
      return { outcome: { jobId: sub.id, status: 'budget-reached' }, handled: 'error' };
    }
    return {
      outcome: { jobId: sub.id, status: await deps.delivery.deliver(sub, payload) },
      handled: 'fired',
    };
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

    /** The address a request names, or null: a malformed id names no file. */
    const addressOf = (id: string) => (ADDRESS_ID_REGEX.test(id) ? deps.jobs.getAddress(id) : null);
    const rateLimit = ingressRateLimit({
      logger: deps.logger,
      isAddress: (id) => addressOf(id) !== null,
    });

    scope.route<{ Params: { addressId: string } }>({
      method: ['GET', 'HEAD', 'POST'],
      url: '/api/webhooks/:addressId',
      bodyLimit: WEBHOOK_BODY_LIMIT,
      config: { rateLimit },
      // After the rate limit and before the body: none is read for an address that does not exist, or for a
      // request that is refused whatever its body says.
      preParsing: async (req, reply) => {
        const { addressId } = req.params;
        const address = addressOf(addressId);
        if (address) {
          // A signed address whose secret cannot be read takes nothing: unchecked is never accepted.
          const unreadable = deps.jobs.secretProblem(addressId);
          if (unreadable === undefined) {
            const wreq = requestOf(req);
            const secrets = secretsNow(address);
            const refusal = refusedUnread(address, secrets, wreq, nowMs());
            if (!refusal) return;
            const mask = masker(secrets);
            const kept = maskedRequest(withoutProof(address, wreq), mask);
            return refuse(reply.code(401), address, kept, mask, refusal);
          }
          deps.logger.error(
            { addressId, problem: unreadable },
            'webhook: refused, cannot check it',
          );
          return reply.code(503).send({ error: 'secrets_unreadable' });
        }
        if (!ADDRESS_ID_REGEX.test(addressId)) {
          return reply.code(400).send({ error: 'invalid address' });
        }
        // Nothing is written for an unknown id: an anonymous caller must not grow the data dir.
        deps.logger.warn({ addressId, ip: req.peer.address }, 'webhook: refused, no such address');
        return reply.code(404).send({ error: 'address not found' });
      },
      handler: async (req, reply) => {
        const addressId = req.params.addressId;
        const address = addressOf(addressId);
        // Removed while its body was arriving.
        if (!address) return reply.code(404).send({ error: 'address not found' });
        const jobs: HookJob[] = [
          ...deps.jobs.jobsOnAddress(addressId),
          ...(address.groups ?? []).flatMap((g) => deps.jobs.jobsOnGroup(g)),
        ].filter((j): j is HookJob => j.trigger.type === 'webhook' && jobFires(j));
        const wreq = requestOf(req);
        const at = nowMs();
        // A handshake that hands over the secret comes before the check, which has nothing to
        // check with yet. It is taken only while the address's window for one is open.
        const offered = offeredSecret(address, wreq, at);
        const shown = withoutProof(address, wreq);
        const mask = masker([
          address.secret,
          address.previousSecret?.secret,
          offered === 'closed' ? undefined : offered,
        ]);
        // A handshake's body carries the secret its sender offers, taken or not: it is kept for nobody.
        const kept = maskedRequest(
          offered === undefined ? shown : { ...shown, raw: Buffer.from(MASK) },
          mask,
        );
        const log = (outcome: WebhookRequestOutcome, reached: WebhookReached[] = []): void =>
          logRequest(addressId, kept, at, outcome, { reached });
        const refused = (status: number, refusal: Refusal): FastifyReply =>
          refuse(reply.code(status), address, kept, mask, refusal);
        if (offered === 'closed') {
          return refused(401, { ok: false, rejection: { code: 'handshake-closed' } });
        }
        if (offered !== undefined) {
          // Whoever posts first in the window sets the secret, so it is not a person's change.
          deps.jobs.patchAddress(addressId, { secret: offered });
          note(address, kept, 'handshake');
          log('handshake');
          return reply.code(200).send({ status: 'handshake' });
        }
        const [secret, ...replaced] = secretsNow(address);
        const verdict = verifyCheck(address.check, secret, wreq, at);
        if (!verdict.ok && !replaced.some((s) => verifyCheck(address.check, s, wreq, at).ok)) {
          return refused(401, verdict);
        }
        const delivery = deliveryOf(address.check, wreq);
        const taken = delivery ? deps.jobs.rememberDelivery(addressId, delivery) : 'new';
        if (taken === 'full') {
          return refused(503, { ok: false, rejection: { code: 'replay-memory-full' } });
        }
        if (taken === 'duplicate') {
          log('duplicate');
          deps.logger.warn({ addressId }, 'webhook: delivery already taken, not dispatched');
          return reply.code(200).send({ status: 'duplicate' });
        }
        const handshake = echoReply(address.handshake, wreq);
        if (handshake) {
          note(address, kept, 'handshake');
          log('handshake');
          return sendHandshake(reply, handshake);
        }
        const subs = deps.jobs.subscriptions.onAddress(addressId, address.groups);
        const results: Outcome[] = [];
        const handled: Handled[] = [];
        for (const job of jobs) {
          const r = await run(job, address, shown);
          results.push(r.outcome);
          handled.push(r.handled);
        }
        for (const sub of subs) {
          const r = await deliver(sub, address, shown);
          results.push(r.outcome);
          handled.push(r.handled);
        }
        if (jobs.length + subs.length === 0) {
          deps.logger.info({ addressId }, 'webhook: accepted, no enabled job is listening');
        }
        note(address, kept, summarise(handled));
        log(
          'accepted',
          results.flatMap((r) => {
            if (NOT_REACHED.has(r.status)) return [];
            const job = jobs.find((j) => j.id === r.jobId);
            if (job) {
              return [
                {
                  jobId: job.id,
                  name: job.name,
                  ...(job.action.type === 'message' ? { chatId: job.action.chatId } : {}),
                  status: r.status,
                },
              ];
            }
            const sub = subs.find((s) => s.id === r.jobId);
            return sub
              ? [
                  {
                    jobId: sub.id,
                    name: sub.line,
                    chatId: sub.chatId,
                    subscription: true,
                    status: r.status,
                  },
                ]
              : [];
          }),
        );
        const only = results.length === 1 ? results[0] : undefined;
        return reply.code(200).send({
          results,
          ...(only ? { status: only.status, ...(only.fireId ? { fireId: only.fireId } : {}) } : {}),
        });
      },
    });
  });
}
