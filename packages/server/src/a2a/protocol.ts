// The parts of A2A 1.0 (https://a2a-protocol.org) this server speaks: its JSON-RPC envelope, its errors, and what
// `ListTasks` and `GetTask` take.

import { z } from 'zod';
import type { RoundState } from '../app-items/rounds.js';

export const A2A_VERSION = '1.0';
export const CARD_PATH = '/.well-known/agent-card.json';
export const RPC_PATH = '/a2a';

/** The extension that says what the standard has no field for; its page is `site/a2a/chat/v1/`. */
export const CHAT_EXTENSION = 'https://patchhq.dev/a2a/chat/v1';

const ERRORS = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  // The protocol leaves these two to the server.
  UNAUTHENTICATED: -32000,
  PERMISSION_DENIED: -32000,
  TASK_NOT_FOUND: -32001,
  UNSUPPORTED_OPERATION: -32004,
  EXTENDED_AGENT_CARD_NOT_CONFIGURED: -32007,
  VERSION_NOT_SUPPORTED: -32009,
} as const;
type Reason = keyof typeof ERRORS;

/** Errors of A2A's own, which carry their reason beside the code. */
const isOwn = (code: number): boolean => code <= -32001 && code >= -32099;

export class A2aError extends Error {
  constructor(
    readonly reason: Reason,
    message: string,
  ) {
    super(message);
  }
}

const RpcId = z.union([z.string(), z.number(), z.null()]);
export type RpcId = z.infer<typeof RpcId>;

const RpcRequest = z.object({
  jsonrpc: z.literal('2.0'),
  id: RpcId.default(null),
  method: z.string(),
  params: z.unknown(),
});
export type RpcRequest = z.infer<typeof RpcRequest>;

export function rpcRequest(body: string): RpcRequest {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    throw new A2aError('PARSE_ERROR', 'The body is not JSON');
  }
  const parsed = RpcRequest.safeParse(value);
  if (!parsed.success) throw new A2aError('INVALID_REQUEST', problemOf(parsed.error));
  return parsed.data;
}

export const rpcResult = (id: RpcId, result: object) => ({ jsonrpc: '2.0', id, result });

export function rpcError(id: RpcId, { reason, message }: A2aError) {
  const code = ERRORS[reason];
  const info = {
    '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
    reason,
    domain: 'a2a-protocol.org',
  };
  return {
    jsonrpc: '2.0',
    id,
    error: { code, message, ...(isOwn(code) ? { data: [info] } : {}) },
  };
}

const problemOf = (error: z.ZodError): string => {
  const { path, message } = error.issues[0]!;
  return `${path.join('.') || 'request'}: ${message}`;
};

export function parseParams<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, params: unknown): T {
  const parsed = schema.safeParse(params ?? {});
  if (!parsed.success) throw new A2aError('INVALID_PARAMS', problemOf(parsed.error));
  return parsed.data;
}

const TASK_STATES = [
  'SUBMITTED',
  'WORKING',
  'COMPLETED',
  'FAILED',
  'CANCELED',
  'INPUT_REQUIRED',
  'REJECTED',
  'AUTH_REQUIRED',
] as const;
const PREFIX = 'TASK_STATE_';

export const taskState = (state: RoundState): string => `${PREFIX}${state}`;

/** An empty value is ProtoJSON's way of leaving a field out. */
const unlessEmpty = <T extends z.ZodTypeAny>(schema: T) =>
  z.union([z.literal('').transform(() => undefined), schema]).optional();

const PageToken = z.string().transform((token, ctx): { at: number; taskId: string } => {
  try {
    const [at, taskId] = z
      .tuple([z.number().int(), z.string()])
      .parse(JSON.parse(Buffer.from(token, 'base64url').toString()));
    return { at, taskId };
  } catch {
    ctx.addIssue({ code: 'custom', message: 'not a page token this server gave' });
    return z.NEVER;
  }
});

export const pageToken = (last: { statusAt: number; taskId: string }): string =>
  Buffer.from(JSON.stringify([last.statusAt, last.taskId])).toString('base64url');

const historyLength = z.number().int().min(0).optional();

export const ListTasksParams = z.object({
  contextId: unlessEmpty(z.string()),
  status: z
    .enum(['TASK_STATE_UNSPECIFIED', ...TASK_STATES.map((s) => `${PREFIX}${s}` as const)])
    .transform((s) => (s === 'TASK_STATE_UNSPECIFIED' ? undefined : s.slice(PREFIX.length)))
    .optional(),
  pageSize: z.number().int().min(1).max(100).default(50),
  pageToken: unlessEmpty(PageToken),
  historyLength,
  statusTimestampAfter: z
    .string()
    .datetime({ offset: true })
    .transform((t) => Date.parse(t))
    .optional(),
  includeArtifacts: z.boolean().default(false),
});

const headerWords = z
  .string()
  .max(4096)
  .regex(/^[\x20-\x7e]*$/, 'must be printable ASCII');

const PushConfigGiven = z.object({
  id: unlessEmpty(z.string().max(200)),
  taskId: z.string().min(1),
  url: z
    .string()
    .max(2048)
    .refine((s) => s.startsWith('https://') && URL.canParse(s), 'must be an https address'),
  token: unlessEmpty(headerWords),
  authentication: z
    .object({
      scheme: z.string().regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/, 'must be an HTTP scheme'),
      credentials: unlessEmpty(headerWords),
    })
    .nullish()
    .transform((a) => a ?? undefined),
});
export const CreatePushConfigParams = PushConfigGiven;
export type PushConfig = z.infer<typeof PushConfigGiven> & { id: string };

export const PushConfigParams = z.object({ taskId: z.string().min(1), id: z.string().min(1) });
/** A task has few enough configs for one page. */
export const ListPushConfigsParams = z.object({ taskId: z.string().min(1) });

export const SubscribeToTaskParams = z.object({ id: z.string().min(1) });

export const GetTaskParams = z.object({ id: z.string().min(1), historyLength });
