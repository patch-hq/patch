// Todoist webhook ingress.
//
//   POST /api/webhooks/todoist — the SHARED ingress. A Todoist app has exactly
//     ONE callback URL, so per-job URLs would cap the server at a single
//     Todoist job. Todoist jobs are ordinary `webhook` jobs with
//     `scheme: "todoist"`, each carrying the app's client secret as its own
//     `secret` (set in the app, not the server env). This route verifies the
//     signature against each such job's secret and FANS OUT: every enabled job
//     whose secret verifies has its own filter evaluated against the payload,
//     and each that passes dispatches its own action. One inbound event fires
//     zero, one, or several jobs.
//
// Todoist signs the raw JSON body with HMAC-SHA256 keyed on the client secret,
// base64-encoded in `X-Todoist-Hmac-SHA256`.

import { createHmac, timingSafeEqual } from 'node:crypto';
import { clientIp } from '../client-ip.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import { evaluateFilter, filterContext, FilterError } from './filter.js';
import { digestPayload, type JobLogs } from './logs.js';
import { ingressRateLimit } from './ingress-rate-limit.js';
import type { JobDispatcher } from './dispatcher.js';
import { jobFires } from './types.js';
import type { Job, JobsInterface } from './types.js';

export interface TodoistIngressDeps {
  jobs: JobsInterface;
  dispatcher: JobDispatcher;
  logs: JobLogs;
  logger: Logger;
  nowMs?: () => number;
}

/** One job's outcome from a single inbound event. */
interface FanoutResult {
  jobId: string;
  status: string;
  fireId?: string;
}

const BODY_LIMIT = 64 * 1024;

/** A SHA-256 digest in canonical base64: 43 chars plus one `=` pad. */
const CANONICAL_SHA256_B64 = /^[A-Za-z0-9+/]{43}=$/;

function safeEqualBase64(a: string, b: string): boolean {
  // Buffer.from(str, 'base64') decodes leniently (skips junk characters,
  // ignores non-canonical trailing bits), so a header that is not the real
  // signature text could still decode to the genuine digest. Require both
  // sides to be canonical base64 first, then compare the decoded bytes.
  if (!CANONICAL_SHA256_B64.test(a) || !CANONICAL_SHA256_B64.test(b)) return false;
  const ab = Buffer.from(a, 'base64');
  const bb = Buffer.from(b, 'base64');
  if (ab.toString('base64') !== a || bb.toString('base64') !== b) return false;
  return timingSafeEqual(ab, bb);
}

/**
 * The bytes the signature covers. Falls back to empty when the custom JSON
 * parser did not run (a non-`application/json` content-type never sets
 * `rawBody`), which is what the sender then has to have signed.
 */
function rawBodyOf(req: FastifyRequest): Buffer {
  return (req as unknown as { rawBody?: Buffer }).rawBody ?? Buffer.alloc(0);
}

function signatureOf(req: FastifyRequest): string | undefined {
  const headers = req.headers as Record<string, string | string[] | undefined>;
  const sigHeader = headers['x-todoist-hmac-sha256'];
  // Defensive: Node's http server joins duplicate occurrences of a
  // non-list header (this isn't `set-cookie`) into a single
  // comma-separated string, so `sigHeader` is never actually an array in
  // practice — this only guards a theoretical alternate transport.
  /* v8 ignore next */
  return Array.isArray(sigHeader) ? sigHeader[0] : sigHeader;
}

/**
 * Evaluate one job's filter against an ALREADY-VERIFIED payload and dispatch
 * its action if it passes, writing that job's own webhooks.jsonl + runs.jsonl
 * lines either way. Shared by both routes, so per-job observability is
 * identical whether the event arrived on the shared URL or a per-job one.
 */
async function evaluateAndDispatch(
  job: Job,
  payload: { payload: unknown },
  deps: TodoistIngressDeps,
  nowMs: () => number,
): Promise<FanoutResult> {
  const jobId = job.id;
  let passed: boolean;
  try {
    passed = await evaluateFilter(job.filter, payload);
  } catch (err) {
    // Defensive: evaluateFilter's contract (jobs/filter.ts) always wraps
    // both its parse and evaluate failure paths in FilterError, so the
    // String(err) fallback is unreachable given the current
    // implementation — kept as a guard against that contract changing.
    /* v8 ignore next */
    const message = err instanceof FilterError ? err.message : String(err);
    deps.logs.appendWebhook({
      ts: nowMs(),
      jobId,
      signature: 'ok',
      scheme: 'todoist',
      filter: 'error',
      status: 200,
      error: message,
    });
    deps.logs.appendRun({
      ts: nowMs(),
      jobId,
      status: 'filter-error',
      trigger: 'webhook',
      payloadDigest: digestPayload(payload),
      error: message,
    });
    return { jobId, status: 'filter-error' };
  }
  if (!passed) {
    deps.logs.appendWebhook({
      ts: nowMs(),
      jobId,
      signature: 'ok',
      scheme: 'todoist',
      filter: 'reject',
      status: 200,
    });
    deps.logs.appendRun({
      ts: nowMs(),
      jobId,
      status: 'filter-rejected',
      trigger: 'webhook',
      payloadDigest: digestPayload(payload),
    });
    return { jobId, status: 'filter-rejected' };
  }
  // Run entry comes from the host's own answer — see the dispatcher
  // (spec/08 ## Execution model step 6).
  let result: ReturnType<typeof deps.dispatcher.dispatch>;
  try {
    result = deps.dispatcher.dispatch(job, payload, 'webhook');
  } catch (err) {
    // One job that cannot be dispatched (e.g. a broken prompt template) must
    // not stop the rest of the fan-out: record it against that job alone.
    const message = (err as Error).message;
    deps.logger.error({ jobId, err: message }, 'todoist: dispatch threw');
    deps.logs.appendWebhook({
      ts: nowMs(),
      jobId,
      signature: 'ok',
      scheme: 'todoist',
      filter: 'pass',
      status: 200,
      error: message,
    });
    deps.logs.appendRun({
      ts: nowMs(),
      jobId,
      status: 'dispatch-error',
      trigger: 'webhook',
      payloadDigest: digestPayload(payload),
      error: message,
    });
    return { jobId, status: 'dispatch-error' };
  }
  deps.logs.appendWebhook({
    ts: nowMs(),
    jobId,
    signature: 'ok',
    scheme: 'todoist',
    filter: 'pass',
    status: 200,
  });
  return { jobId, status: result.status, fireId: result.id };
}

export function registerTodoistRoutes(app: FastifyInstance, deps: TodoistIngressDeps): void {
  const nowMs = deps.nowMs ?? ((): number => Date.now());
  const rateLimit = ingressRateLimit({
    jobs: deps.jobs,
    logs: deps.logs,
    logger: deps.logger,
    nowMs,
    resolveScheme: () => 'todoist',
  });

  // ---- SHARED ingress: one URL for the whole Todoist app, fans out. ----
  //
  // Registered as a STATIC path, so find-my-way prefers it over the parametric
  // `/api/webhooks/:jobId` that would otherwise swallow `/api/webhooks/todoist`
  // as a (malformed) jobId.
  //
  // The rate-limit bucket degrades to per-source-IP here: there is no `:jobId`
  // param, so the key is `|<ip>`. That is the right shape for a route every
  // Todoist event shares, and a 429 is audited on the server logger (no per-job
  // line, since no job has been identified yet).
  app.post(
    '/api/webhooks/todoist',
    { bodyLimit: BODY_LIMIT, config: { rateLimit } },
    async (req, reply) => {
      const sig = signatureOf(req);
      const raw = rawBodyOf(req);
      const hooks = deps.jobs
        .list()
        .filter(
          (j) => j.trigger.type === 'webhook' && j.trigger.scheme === 'todoist' && jobFires(j),
        );
      if (!hooks.some((j) => j.trigger.type === 'webhook' && j.trigger.secret)) {
        // NO FALLBACK: nothing configured to verify against refuses rather
        // than accepting unverified posts (spec/08 § Shared ingress).
        deps.logger.error(
          { ip: clientIp(req) },
          'todoist: refused — no todoist webhook job with a secret, cannot verify the signature',
        );
        return reply.code(503).send({ error: 'no todoist webhook job with a secret configured' });
      }
      if (!sig) {
        deps.logger.warn({ ip: clientIp(req) }, 'todoist (shared): missing signature header');
        return reply.code(401).send({ error: 'missing x-todoist-hmac-sha256' });
      }
      const matches = (secret: string | undefined): boolean =>
        !!secret && safeEqualBase64(sig, createHmac('sha256', secret).update(raw).digest('base64'));
      const targets: Job[] = hooks.filter(
        (j) => j.trigger.type === 'webhook' && matches(j.trigger.secret),
      );
      if (targets.length === 0) {
        deps.logger.warn({ ip: clientIp(req) }, 'todoist (shared): signature rejected');
        return reply.code(401).send({ error: 'signature rejected' });
      }
      const payload = filterContext(nowMs(), req.body as unknown);
      const results: FanoutResult[] = [];
      for (const job of targets) {
        results.push(await evaluateAndDispatch(job, payload, deps, nowMs));
      }
      return reply.code(200).send({ results });
    },
  );
}
