import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { RateLimiter } from '../rate-limit.js';
import type { RouteDef, RouteParts, RouteResult } from './contract/index.js';
import { Refusal, parse } from './errors.js';

export interface RouteKitDeps {
  limiter: RateLimiter;
}

export type RouteKit = ReturnType<typeof createRouteKit>;

/** What every control route shares: rate limiting and registration from the contract. */
export function createRouteKit({ limiter }: RouteKitDeps) {
  return {
    /**
     * Registers `entry` at its method and path. The body is parsed against the entry's
     * schema (a mismatch is a 400 `invalid_input`); params and query are typed but left
     * as received, for a handler that validates them to do so itself. `before` runs first,
     * for a refusal that does not depend on the request (a feature switched off).
     */
    route<D extends RouteDef>(
      app: FastifyInstance,
      entry: D,
      handler: (
        ctx: RouteParts<D> & { req: FastifyRequest; reply: FastifyReply },
      ) => RouteResult<D> | Promise<RouteResult<D>>,
      before?: () => void,
    ): void {
      app.route({
        method: entry.method,
        url: entry.path,
        handler: async (req, reply) => {
          before?.();
          return handler({
            params: req.params,
            query: req.query,
            body: entry.body ? parse(entry.body, req.body) : undefined,
            req,
            reply,
          } as Parameters<typeof handler>[0]);
        },
      });
    },
    /** One slot of `key`'s window, or a 429 saying when the next frees. */
    limit(key: string): void {
      if (limiter.check(key)) return;
      const retryAfter = limiter.retryAfterSeconds(key);
      throw new Refusal(
        429,
        {
          error: 'rate_limited',
          message: `rate limit exceeded (${limiter.maxPerWindow} calls / ${limiter.windowSeconds}s); retry after ${retryAfter}s`,
        },
        {
          'Retry-After': String(retryAfter),
          'X-RateLimit-Limit': String(limiter.maxPerWindow),
          'X-RateLimit-Remaining': '0',
          'X-RateLimit-Reset': String(retryAfter),
        },
      );
    },
  };
}
