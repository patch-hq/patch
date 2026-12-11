import type { RateLimiter } from '../rate-limit.js';
import { Refusal } from './errors.js';

export interface ToolLogEntry {
  tool: string;
  callerChatId?: string | undefined;
  targetChatId?: string | undefined;
  durationMs: number;
  ok: boolean;
  err?: string;
}

/** Who a tool call was for; the handler may fill in `targetChatId` once it knows it. */
export type LogFields = Omit<ToolLogEntry, 'durationMs' | 'ok' | 'err'>;

export interface RouteKitDeps {
  toolLog: (entry: ToolLogEntry) => void;
  limiter: RateLimiter;
}

export type RouteKit = ReturnType<typeof createRouteKit>;

/** What every control route shares: tool logging and rate limiting. */
export function createRouteKit({ toolLog, limiter }: RouteKitDeps) {
  return {
    toolLog,

    /** Runs `fn` and records the tool call: ok, or the refusal's code. */
    async logged<T>(entry: LogFields, fn: (entry: LogFields) => T | Promise<T>): Promise<T> {
      const start = Date.now();
      try {
        const value = await fn(entry);
        toolLog({ ...entry, durationMs: Date.now() - start, ok: true });
        return value;
      } catch (err) {
        if (err instanceof Refusal) {
          toolLog({ ...entry, durationMs: Date.now() - start, ok: false, err: err.code });
        }
        throw err;
      }
    },

    /** One slot of `key`'s window, or a 429 saying when the next frees; a refusal inside `logged` is recorded there. */
    limit(key: string, entry?: LogFields): void {
      if (limiter.check(key)) return;
      if (entry) toolLog({ ...entry, durationMs: 0, ok: false, err: 'rate_limited' });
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
