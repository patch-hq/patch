// What an agent may do on a route: nothing asked, never, or something the person is asked about, which
// a subject builds from the real request.

import type { FastifyRequest } from 'fastify';
import type { ChatSummary, HostFileOp, PermissionMode, SharedSettings } from '@patch/wire';
import type { RequestId, Use } from '@patch/wire/access';
import type { Template } from '../artifact-library.js';
import type { Refused } from '../caller/caller.js';
import type { Asker, Request } from './permit.js';

/** The parts of a request a subject reads: the same parsed values its handler is given. */
export interface AgentRequest {
  method: string;
  /** Path and query, as sent. */
  url: string;
  params: Readonly<Record<string, string>>;
  query: Readonly<Record<string, unknown>>;
  body: unknown;
  /** The chat whose agent asks, and the computer it is on. */
  chatId: string;
  hostId: string;
}

/** What the server calls the things a request names by id. Undefined: there is no such thing. */
export interface Lookups {
  chat(id: string): Promise<ChatSummary | undefined>;
  job(id: string): string | undefined;
  webhook(id: string): string | undefined;
  webhookGroup(id: string): string | undefined;
  /** The webhook a logged request came to. */
  webhookOfRequest(id: string): string | undefined;
  /** The text with every webhook's secret masked. */
  hideSecrets(text: string): string;
  hook(id: string): string | undefined;
  /** The shared settings as they are now. */
  settings(): SharedSettings;
  memory(id: string): string | undefined;
  template(id: string): Template | undefined;
  device(surfaceId: string): string | undefined;
  signIn(id: string): string | undefined;
  account(id: string): string | undefined;
  draft(id: string): { hostId?: string; folder?: string; text: string; model?: string } | undefined;
  /** The model a chat runs on, the account's default when none is named, and the mode it starts in when none is. */
  newChat(model: string | undefined): { model: string; usualMode: PermissionMode };
  /** The chats a bulk action would act on now. */
  bulkTargets(body: unknown): Promise<string[] | undefined>;
  /** What the paths of `op` really come to on that computer, as it says. */
  file(at: {
    /** The computer the asking chat is on. */
    from: string;
    hostId: string;
    op: HostFileOp;
    path: string | undefined;
    to?: string | undefined;
  }): Promise<{ path: string; to?: string | undefined } | Refused>;
}

export type Need = Pick<Request, 'lineage'> & {
  /** What a person is asked about. Empty: nothing. */
  uses: readonly Use[];
  /** The handler shows an agent only what it is shown unasked, which is what one on a host too old to ask gets. */
  narrows?: true;
  /** Only a turn outside content started is asked. */
  freeInOrdinary?: boolean;
  /** What the handler is given instead, when the request names what it acts on indirectly. */
  body?: unknown;
  query?: unknown;
};
/** `open`: the chat acting as itself, or following up what a person already allowed. Nothing is asked, whatever started the turn. */
type Wants = Need | 'open' | 'never' | Refused;
export type Subject = (req: AgentRequest, look: Lookups) => Wants | Promise<Wants>;
export type AgentStance = 'open' | 'never' | Subject;

export const agentRequest = (req: FastifyRequest, { chatId, hostId }: Asker): AgentRequest => ({
  chatId,
  hostId,
  method: req.method,
  url: req.url,
  params: req.params as Record<string, string>,
  query: req.query as Record<string, unknown>,
  body: req.body ?? undefined,
});

export const use = (request: RequestId, subject: unknown): Use => ({ request, subject });
/**
 * The subject, for a route by which a chat is told something. What it does unasked, a turn outside content
 * started is asked about as putting something in front of a person: its host's own tools mark what they send
 * as that content's, and this way loses the mark.
 */
export const tells =
  (subject: Subject): Subject =>
  async (req, look) => {
    const wants = await subject(req, look);
    return wants === 'open'
      ? need(
          'device.show',
          { screen: 'Patch', shows: wordsOf(req.body) ?? req.url },
          { freeInOrdinary: true },
        )
      : wants;
  };
/** The subject, for what is the parent's to do: a subagent is held to the setting for it, however near the chat is to it. */
export const parents =
  (subject: Subject): Subject =>
  async (req, look) => {
    const wants = await subject(req, look);
    const own = (await look.chat(req.chatId))?.subagentOf === undefined;
    return own || typeof wants === 'string' || 'refusal' in wants
      ? wants
      : { ...wants, lineage: 'not-enough' };
  };
export const need = (
  request: RequestId,
  subject: unknown,
  how: Pick<Need, 'lineage' | 'narrows' | 'freeInOrdinary' | 'body' | 'query'> = {},
): Need => ({ uses: [use(request, subject)], ...how });

const reads = new WeakMap<object, Set<string>>();

/** A field of the body read to decide something, which is not shown for it. */
export const peek = (body: unknown, name: string): unknown =>
  body !== null && typeof body === 'object' ? (body as Record<string, unknown>)[name] : undefined;

/** A field of the body, whatever the body turned out to be. Reading it is how a subject says the card shows it. */
export const field = (body: unknown, name: string): unknown => {
  if (body !== null && typeof body === 'object') {
    reads.set(body, (reads.get(body) ?? new Set()).add(name));
  }
  return peek(body, name);
};
export const textField = (body: unknown, name: string): string | undefined => {
  const value = field(body, name);
  return typeof value === 'string' && value !== '' ? value : undefined;
};

/** Whether a subject read this field of the query or body, and so the card has a row for it. */
export const wasRead = (from: unknown, name: string): boolean =>
  from !== null && typeof from === 'object' && (reads.get(from)?.has(name) ?? false);

export const isRecord = (body: unknown): body is Record<string, unknown> =>
  body !== null && typeof body === 'object' && !Array.isArray(body);

/** A text as a card shows it: a card has no line for an empty one, and emptying something is a change. */
export const orEmpty = (value: string): string => (value === '' ? '(empty)' : value);

/** Everything a body says, as a person reads it: a lone field on one line, anything more as its JSON. */
export function wordsOf(body: unknown): string | undefined {
  if (body === undefined || body === null) return undefined;
  if (typeof body !== 'object') return orEmpty(String(body));
  if (!isRecord(body)) return JSON.stringify(body, null, 2);
  const [first, ...more] = Object.entries(body);
  if (first === undefined) return undefined;
  const [name, value] = first;
  return more.length > 0 || (value !== null && typeof value === 'object')
    ? JSON.stringify(body, null, 2)
    : `${name}: ${orEmpty(String(value))}`;
}

/** What decides what a body does: all of it but what only ties a request to its answer or to a repeat of it. */
export const meaningOf = (body: unknown): unknown =>
  isRecord(body)
    ? Object.fromEntries(
        Object.entries(body).filter(([name]) => name !== 'localId' && name !== 'requestId'),
      )
    : body;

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

/** A time in epoch milliseconds as a card shows it, or whatever was sent in its place. */
export const timeOf = (ms: unknown): string | undefined => {
  if (ms === undefined) return undefined;
  const date = new Date(typeof ms === 'number' ? ms : NaN);
  return Number.isNaN(date.getTime()) ? String(ms) : date.toISOString();
};

/** A thing by the name it goes by and its id, since two may share a name. */
export const named = (name: string | undefined, id: string): string =>
  name === undefined || name === id ? id : `${name} (${id})`;

/** A look at Patch's computers, models, accounts or settings, which any chat's ordinary turn makes unasked. */
export const seesFree =
  (what: string): Subject =>
  () =>
    need('computers.see', { what }, { freeInOrdinary: true });

/** The same look, asked about in every turn. */
export const sees =
  (what: string): Subject =>
  () =>
    need('computers.see', { what });

/** A request that says which chat it is for: the caller's own, since nothing lets an agent act as another. */
export const asItself: Subject = ({ body, chatId }) =>
  field(body, 'chatId') === undefined || field(body, 'chatId') === chatId ? 'open' : 'never';
