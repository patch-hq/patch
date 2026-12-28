// What an agent may do on a route: nothing asked, never, or something the person is asked about, which
// a subject builds from the real request.

import type { FastifyRequest } from 'fastify';
import type { ActionId, ChatSummary, SensitiveUse } from '@patch/wire';
import type { Asker, Request } from './permit.js';

/** The parts of a request a subject reads: the same parsed values its handler is given. */
export interface AgentRequest {
  method: string;
  /** Path and query, as sent. */
  url: string;
  params: Readonly<Record<string, string>>;
  query: Readonly<Record<string, unknown>>;
  body: unknown;
  /** The chat whose agent asks. */
  chatId: string;
  /** Its turn was started by outside content. */
  restricted: boolean;
}

/** What the server calls the things a request names by id. Undefined: there is no such thing. */
export interface Lookups {
  chat(id: string): Promise<ChatSummary | undefined>;
  job(id: string): string | undefined;
  webhook(id: string): string | undefined;
  webhookGroup(id: string): string | undefined;
  /** The webhook a logged request came to. */
  webhookOfRequest(id: string): string | undefined;
  hook(id: string): string | undefined;
  memory(id: string): string | undefined;
  device(surfaceId: string): string | undefined;
  signIn(id: string): string | undefined;
  account(id: string): string | undefined;
  draft(id: string): { hostId?: string; folder?: string; text: string } | undefined;
  /** The chats a bulk action would act on now. */
  bulkTargets(body: unknown): Promise<string[] | undefined>;
  isComputer(hostId: string): boolean;
}

export type Need = Pick<Request, 'uses' | 'lineage'> & {
  /** What the handler is given instead, when the request names what it acts on indirectly. */
  body?: unknown;
};
export type Subject = (
  req: AgentRequest,
  look: Lookups,
) => Need | 'open' | 'never' | Promise<Need | 'open' | 'never'>;
export type AgentStance = 'open' | 'never' | Subject;

export const agentRequest = (req: FastifyRequest, asker: Asker): AgentRequest => ({
  chatId: asker.chatId,
  restricted: asker.restricted === true,
  method: req.method,
  url: req.url,
  params: req.params as Record<string, string>,
  query: req.query as Record<string, unknown>,
  body: req.body ?? undefined,
});

export const use = (action: ActionId, subject: unknown): SensitiveUse => ({ action, subject });
export const need = (action: ActionId, subject: unknown, lineage?: Request['lineage']): Need => ({
  uses: [use(action, subject)],
  ...(lineage === undefined ? {} : { lineage }),
});

/** A field of the body, whatever the body turned out to be. */
export const field = (body: unknown, name: string): unknown =>
  body !== null && typeof body === 'object' ? (body as Record<string, unknown>)[name] : undefined;
export const textField = (body: unknown, name: string): string | undefined => {
  const value = field(body, name);
  return typeof value === 'string' && value !== '' ? value : undefined;
};

/** Everything a body says, as a person reads it: a lone value as itself, anything more as its JSON. */
export function wordsOf(body: unknown): string | undefined {
  if (body === undefined || body === null) return undefined;
  const values = typeof body === 'object' && !Array.isArray(body) ? Object.values(body) : [body];
  if (values.length === 0) return undefined;
  if (values.length === 1 && (values[0] === null || typeof values[0] !== 'object')) {
    return String(values[0]);
  }
  return JSON.stringify(body, null, 2);
}

/** The body with the values of these fields left out of sight, wherever they are: a secret is hashed, never shown or kept. */
export function without(body: unknown, secrets: readonly string[]): unknown {
  if (Array.isArray(body)) return body.map((v) => without(v, secrets));
  if (body === null || typeof body !== 'object') return body;
  return Object.fromEntries(
    Object.entries(body).map(([k, v]) => [
      k,
      secrets.includes(k) && v != null ? '(not shown)' : without(v, secrets),
    ]),
  );
}

/** A thing by the name it goes by and its id, since two may share a name. */
export const named = (name: string | undefined, id: string): string =>
  name === undefined || name === id ? id : `${name} (${id})`;

/** A request that says which chat it is for: the caller's own, since nothing lets an agent act as another. */
export const asItself: Subject = ({ body, chatId }) =>
  field(body, 'chatId') === undefined || field(body, 'chatId') === chatId ? 'open' : 'never';
