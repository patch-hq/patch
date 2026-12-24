import type { FastifyError, FastifyInstance, FastifyReply } from 'fastify';
import type { z } from 'zod';
import { StartRefused } from '../chat/confinement.js';
import { ChatNotFoundError } from '../chat/errors.js';
import { AccountsRpcError, type ServerApiCall, type ServerApiRpc } from '../accountsClient.js';
import { RemoteRelayError } from '../remote-relay.js';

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

/**
 * One call to the server over the link, answered with its body. A refusal comes back as the
 * server worded it (`{error, message}`), so a tool that was refused reads the server's reason.
 */
export async function askServer(serverApi: ServerApiRpc, call: ServerApiCall): Promise<unknown> {
  let ans;
  try {
    ans = await serverApi(call);
  } catch (err) {
    throw linkFailure(err, 502);
  }
  if (ans.status < 400) return ans.body;
  const said = ans.body as { error?: unknown } | undefined;
  throw typeof said?.error === 'string'
    ? new Refusal(ans.status, said as Refusal['body'])
    : refuse(
        ans.status,
        'server_refused',
        `${call.method} ${call.path}: server answered ${ans.status}`,
      );
}

/** A request about one of this host's chats that failed: a refused start says so itself, no such chat is a 404, anything else the caller's input. */
export function chatFailure(err: unknown): Refusal {
  if (err instanceof StartRefused) return refuse(err.status, err.code, err);
  return err instanceof ChatNotFoundError
    ? refuse(404, 'chat_not_found', err)
    : refuse(400, 'invalid_input', err);
}

/** Runs a call on one of this host's chats, answering its failure as `chatFailure` does. */
export async function viaChat<T>(call: () => T | Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (err) {
    throw chatFailure(err);
  }
}

/**
 * The status a refusal relayed from the server is answered with. `forbidden` is the server's reach
 * gate with `agentsControlChats` off, and its message says so. Any other code is a 502.
 */
export const relayedStatus = (code: string): number =>
  code === 'chat_not_found'
    ? 404
    : code === 'capability_unsupported'
      ? 409
      : code === 'forbidden'
        ? 403
        : 502;

/** A failed read of, or request to, a chat on another host. */
export function relayFailure(err: unknown): Refusal {
  const code = err instanceof RemoteRelayError ? err.code : 'sdk_error';
  return refuse(relayedStatus(code), code, err);
}

/** Answers a thrown `Refusal` with its status and body; anything else is not this module's to answer. */
export function replyRefusal(err: unknown, reply: FastifyReply): boolean {
  if (!(err instanceof Refusal)) return false;
  void reply.code(err.status).headers(err.headers).send(err.body);
  return true;
}

/** A stop refused because the chat's provider does not declare interrupt (spec/02 § Provider adapters). */
export const INTERRUPT_UNSUPPORTED = {
  error: 'capability_unsupported',
  message: "interrupting a turn is not supported by this chat's provider",
} as const;

/**
 * A cross-host `patch_spawn` the NAMED host refused (or never answered).
 * Carries that host's own error code so the tool call fails with the real
 * reason instead of reporting a chat that was never created.
 */
export class RemoteSpawnError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'RemoteSpawnError';
  }
}

/**
 * Every error answers `{ error, message }` (spec/02 § Control IPC): a stable
 * machine-readable `error` code plus a human `message`, including fastify's own
 * (a malformed JSON body) and an unknown route.
 */
export function installErrorHandlers(app: FastifyInstance): void {
  app.setErrorHandler((err: FastifyError, _req, reply) => {
    if (replyRefusal(err, reply)) return;
    const statusCode = err.statusCode ?? 500;
    const slug =
      err.code === 'FST_ERR_CTP_INVALID_JSON_BODY' || err.code === 'FST_ERR_CTP_EMPTY_JSON_BODY'
        ? 'invalid_json'
        : statusCode >= 500
          ? 'internal_error'
          : 'bad_request';
    void reply.code(statusCode).send({ error: slug, message: err.message });
  });
  app.setNotFoundHandler((req, reply) => {
    void reply
      .code(404)
      .send({ error: 'not_found', message: `route not found: ${req.method} ${req.url}` });
  });
}
