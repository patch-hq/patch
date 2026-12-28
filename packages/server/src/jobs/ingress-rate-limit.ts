// Rate-limit policy for the UNTRUSTED webhook ingress route
// (`/api/webhooks/:addressId`).
//
// spec/10-auth.md ## What's trusted vs untrusted, line 151:
//   "Webhook callers (Todoist) | Untrusted. Rate-limit, JSONata-filter,
//    no code exec."
//
// Two properties this module exists to hold:
//
//   1. PER-ADDRESS BUCKETS. The server's rate-limit key is the edge caller, so
//      one bucket would be shared by every webhook address and one noisy sender
//      would 429 every OTHER address. The key is therefore
//      `<addressId>|<caller>`: each address gets its own bucket, and an address
//      is still bounded per caller.
//
//   2. THE 429 IS AUDITED, on the server logger. An address's id can be a
//      well-known one (`todoist`), so a refusal writes nothing under the
//      account's data dir: that would let an anonymous caller grow it.

import type { FastifyRequest } from 'fastify';
import { callerKey } from '../edge/index.js';
import type { Logger } from 'pino';

/** Max inbound hits per job per source IP, per window. */
export const INGRESS_RATE_LIMIT_MAX = 60;
export const INGRESS_RATE_LIMIT_WINDOW = '1 minute';

export interface IngressRateLimitDeps {
  logger: Logger;
  /** Whether an address by this id exists. */
  isAddress: (addressId: string) => boolean;
}

function addressIdOf(req: FastifyRequest): string {
  const params = req.params as { addressId?: unknown } | undefined;
  const id = params?.addressId;
  return typeof id === 'string' ? id : '';
}

/** The subset of @fastify/rate-limit's response context this module reads. */
interface RateLimitErrorContext {
  statusCode: number;
  after: string;
}

/**
 * The `config.rateLimit` block for an untrusted webhook ingress route.
 */
export function ingressRateLimit(deps: IngressRateLimitDeps): {
  max: number;
  timeWindow: string;
  keyGenerator: (req: FastifyRequest) => string;
  errorResponseBuilder: (req: FastifyRequest, context: RateLimitErrorContext) => object;
} {
  return {
    max: INGRESS_RATE_LIMIT_MAX,
    timeWindow: INGRESS_RATE_LIMIT_WINDOW,
    // An id that names nothing is the caller's own invention, so all of them share one bucket.
    keyGenerator: (req) => {
      const id = addressIdOf(req);
      return `${deps.isAddress(id) ? id : ''}|${callerKey(req.peer)}`;
    },
    errorResponseBuilder: (req, context) => {
      const reason = `rate limited: more than ${INGRESS_RATE_LIMIT_MAX} inbound hits per ${INGRESS_RATE_LIMIT_WINDOW}, retry in ${context.after}`;
      deps.logger.warn(
        { addressId: addressIdOf(req).slice(0, 64), ip: req.peer.address },
        'webhook ingress: rate limited',
      );
      // @fastify/rate-limit THROWS whatever this returns (index.js:333), so it
      // must be an Error carrying `statusCode` — a plain object loses the code
      // and falls through to the 500 safety net.
      const err = new Error(reason) as Error & { statusCode?: number };
      err.statusCode = context.statusCode;
      return err;
    },
  };
}
