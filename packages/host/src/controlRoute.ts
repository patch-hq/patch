import type { FastifyReply, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import { ChatNotFoundError } from './chat/errors.js';
import { AccountsRpcError } from './accountsClient.js';
import type { RateLimiter } from './rate-limit.js';
import { RemoteRelayError } from './remote-relay.js';

/** A route's refusal: the status and body the caller is answered with. */
export class Refusal extends Error {
  constructor(
    readonly status: number,
    readonly body: { error: string; message?: string } & Record<string, unknown>,
    readonly headers: Record<string, string> = {},
  ) {
    super(body.message ?? body.error);
  }
  get code(): string {
    return this.body.error;
  }
}

/** The `{error, message}` envelope; `detail` is an error or text. */
export const refuse = (status: number, code: string, detail?: unknown): Refusal =>
  new Refusal(status, {
    error: code,
    ...(detail === undefined
      ? {}
      : { message: detail instanceof Error ? detail.message : String(detail) }),
  });

/** The request input as the schema's type; a mismatch is a 400 `invalid_input`. */
export function parse<S extends z.ZodTypeAny>(schema: S, input: unknown): z.infer<S> {
  const result = schema.safeParse(input);
  if (!result.success) throw refuse(400, 'invalid_input', result.error.message);
  return result.data;
}

/** The CLI's flavour of `parse`: a `bad_request` carrying the field errors. */
export function parseCli<S extends z.ZodTypeAny>(schema: S, input: unknown): z.infer<S> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new Refusal(400, { error: 'bad_request', detail: result.error.flatten() });
  }
  return result.data;
}

export const errorMessage = (err: unknown): string =>
  err instanceof Error ? err.message : String(err);

/** A failed call to the server over the link: `link_offline` and `timeout` keep their own status. */
export function linkFailure(err: unknown, otherStatus: number, timeoutStatus = 504): Refusal {
  const code = err instanceof AccountsRpcError ? err.code : 'internal';
  const status = code === 'link_offline' ? 503 : code === 'timeout' ? timeoutStatus : otherStatus;
  return refuse(status, code, err);
}

/** A request about one of this host's chats that failed: no such chat is a 404, anything else the caller's input. */
export function chatFailure(err: unknown): Refusal {
  return err instanceof ChatNotFoundError
    ? refuse(404, 'chat_not_found', err)
    : refuse(400, 'invalid_input', err);
}

/** A failed read of, or request to, a chat on another host. */
export function relayFailure(err: unknown): Refusal {
  const code = err instanceof RemoteRelayError ? err.code : 'sdk_error';
  return refuse(code === 'chat_not_found' ? 404 : 502, code, err);
}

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
  /** False while the host has no daemon: every route that needs one answers 503. */
  ready: () => boolean;
  toolLog: (entry: ToolLogEntry) => void;
  limiter: RateLimiter;
}

/** Answers a thrown `Refusal` with its status and body; anything else is not this module's to answer. */
export function replyRefusal(err: unknown, reply: FastifyReply): boolean {
  if (!(err instanceof Refusal)) return false;
  void reply.code(err.status).headers(err.headers).send(err.body);
  return true;
}

/** The plumbing every control route shares: the readiness gate, tool logging and rate limiting. */
export function createRouteKit({ ready, toolLog, limiter }: RouteKitDeps) {
  return {
    /** A `preHandler` answering 503 until `isReady`; the daemon's by default. */
    gate:
      (isReady: () => boolean = ready, message = 'host not initialised') =>
      async (_req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> =>
        isReady() ? undefined : reply.code(503).send({ error: message }),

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
