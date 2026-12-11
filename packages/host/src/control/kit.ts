import type { RateLimiter } from '../rate-limit.js';
import { Refusal } from './errors.js';

export interface RouteKitDeps {
  limiter: RateLimiter;
}

export type RouteKit = ReturnType<typeof createRouteKit>;

/** What every control route shares: tool logging and rate limiting. */
export function createRouteKit({ toolLog, limiter }: RouteKitDeps) {
  return {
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
