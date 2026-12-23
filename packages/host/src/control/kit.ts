import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { RateLimiter } from '../rate-limit.js';
import type { RouteDef, RouteParts, RouteResult } from '@patch/wire/control';
import { Refusal, parse, parseCli } from './errors.js';

export interface RouteKitDeps {
  limiter: RateLimiter;
}

export type RouteKit = ReturnType<typeof createRouteKit>;

/** What every control route shares: rate limiting and registration from the contract. */
export function createRouteKit({ limiter }: RouteKitDeps) {
  type Handler<D extends RouteDef> = (
    ctx: RouteParts<D> & { req: FastifyRequest; reply: FastifyReply },
  ) => RouteResult<D> | Promise<RouteResult<D>>;

  const register = <D extends RouteDef>(
    app: FastifyInstance,
    entry: D,
    handler: Handler<D>,
    parseBody: typeof parse,
    before?: (req: FastifyRequest) => void,
  ): void => {
    app.route({
      method: entry.method,
      url: entry.path,
      handler: async (req, reply) => {
        before?.(req);
        return handler({
          params: entry.params ? parseBody(entry.params, req.params) : req.params,
          query: req.query,
          body: entry.body ? parseBody(entry.body, req.body) : undefined,
          req,
          reply,
        } as Parameters<Handler<D>>[0]);
      },
    });
  };

  return {
    /**
     * Registers `entry` at its method and path. The body is parsed against the entry's
     * schema and the params against theirs (a mismatch is a 400 `invalid_input`, params first);
     * query is typed but left as received, for a handler that validates it itself. `before` runs first,
     * for a refusal that does not depend on the input (a feature switched off, a caller the route is not for).
     */
    route<D extends RouteDef>(
      app: FastifyInstance,
      entry: D,
      handler: Handler<D>,
      before?: (req: FastifyRequest) => void,
    ): void {
      register(app, entry, handler, parse, before);
    },
    /** `route` for the CLI's routes, whose body mismatch is a 400 `bad_request` carrying the field errors. */
    cliRoute<D extends RouteDef>(
      app: FastifyInstance,
      entry: D,
      handler: Handler<D>,
      before?: (req: FastifyRequest) => void,
    ): void {
      register(app, entry, handler, parseCli, before);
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
