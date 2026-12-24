// Who is calling the control socket (spec/02 § Control IPC): the host user's own
// CLI, holding `local.key`, or one chat's agent, holding that chat's token.

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { HOST_CALLER_ID, agentsControlChatsOff } from '@patch/wire';
import { mayReach } from '../chat/confinement.js';
import type { Daemon } from '../chatRunner.js';
import type { ChatState } from '../chatState.js';
import { refuse } from './errors.js';

export type ControlCaller = { kind: 'host' } | { kind: 'chat'; chatId: string };

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by the control socket's auth hook on every route but `/healthz`. */
    controlCaller?: ControlCaller;
  }
}

const PREFIX = 'chat.';

const mac = (secret: Buffer, chatId: string): Buffer =>
  createHmac('sha256', secret).update(chatId).digest();

/** One chat's bearer. Derived from the host's secret, so nothing is kept per chat. */
export function chatToken(secret: Buffer, chatId: string): string {
  return `${PREFIX}${chatId}.${mac(secret, chatId).toString('base64url')}`;
}

const sameText = (a: string, b: string): boolean =>
  timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

/** The caller a bearer proves, or undefined for one that proves nothing. */
export function callerFromBearer(
  bearer: string,
  keys: { localKey: string; secret: Buffer },
): ControlCaller | undefined {
  if (!bearer.startsWith(PREFIX)) {
    return sameText(bearer, keys.localKey) ? { kind: 'host' } : undefined;
  }
  const end = bearer.lastIndexOf('.');
  const chatId = bearer.slice(PREFIX.length, end);
  if (chatId.length === 0) return undefined;
  const given = Buffer.from(bearer.slice(end + 1), 'base64url');
  const expected = mac(keys.secret, chatId);
  return given.length === expected.length && timingSafeEqual(given, expected)
    ? { kind: 'chat', chatId }
    : undefined;
}

export function callerOf(req: FastifyRequest): ControlCaller {
  if (!req.controlCaller)
    throw new Error(`control: ${req.method} ${req.url} reached without a caller`);
  return req.controlCaller;
}

/** The calling chat's id, on a route that only a chat can call. */
export function callerChat(req: FastifyRequest): string {
  const caller = callerOf(req);
  if (caller.kind !== 'chat') {
    throw refuse(
      403,
      'chat_only',
      'this route acts on the calling chat, and the caller is not one',
    );
  }
  return caller.chatId;
}

/** Refuses a chat, on a route that changes this host or the account for everyone on it. */
export function hostOnly(req: FastifyRequest): void {
  if (callerOf(req).kind === 'chat') {
    throw refuse(
      403,
      'host_only',
      `${req.method} ${req.routeOptions.url} is done by a person, at the host's own terminal or on a Patch surface. An agent cannot do it.`,
    );
  }
}

/** What only a person asks of a chat on another host: the server cannot tell which chat is asking. */
const PERSONS_CHAT_ACTIONS: ReadonlySet<string> = new Set(['resume-now', 'continue-turn', 'model']);

/** Whether a path as `serverPath` reads it is one of those. A part that does not decode counts as one. */
export function isPersonsChatAction({ pathname }: URL): boolean {
  let segments: string[];
  try {
    segments = pathname.split('/').map((s) => decodeURIComponent(s));
  } catch {
    return true;
  }
  const [, api, chats, , action] = segments;
  return api === 'api' && chats === 'chats' && PERSONS_CHAT_ACTIONS.has(action ?? '');
}

const SERVER = 'http://server';

/**
 * The path a caller asks the server for, read once: what is checked here is what is sent, so the
 * server cannot read another route out of the same text. Anything that names a server is refused.
 */
export function serverPath(path: string): URL {
  const url = URL.canParse(path, SERVER) ? new URL(path, SERVER) : null;
  if (url === null || path.startsWith('//') || url.origin !== SERVER) {
    throw refuse(400, 'invalid_path', `not a path on the server: ${path}`);
  }
  return url;
}

/**
 * Refuses a chat while `agentsControlChats` is off, on a route that acts with this host's whole
 * authority on the account rather than on one chat.
 */
export function acrossAccount(req: FastifyRequest, daemon: Pick<Daemon, 'opts'>): void {
  if (callerOf(req).kind === 'chat' && !daemon.opts.agentsControlChats()) {
    throw refuse(
      403,
      'agents_control_chats_off',
      agentsControlChatsOff(
        `${req.method} ${req.routeOptions.url}, which acts on the whole account,`,
      ),
    );
  }
}

/** The caller as the id a relay or a rate limit names it by. */
export function callerId(req: FastifyRequest): string {
  const caller = callerOf(req);
  return caller.kind === 'chat' ? caller.chatId : HOST_CALLER_ID;
}

type Reached = Pick<Daemon, 'chatState' | 'opts' | 'listAll'>;

/** Whether the caller reaches `targetChatId` on this host: a person's own terminal any chat, a chat what `mayReach` gives it. */
export function reaches(req: FastifyRequest, targetChatId: string, daemon: Reached): boolean {
  const caller = callerOf(req);
  return (
    caller.kind === 'host' ||
    mayReach(caller.chatId, targetChatId, daemon.chatState, daemon.opts.agentsControlChats())
  );
}

/**
 * `targetChatId`, on a route this host serves without the server's reach gate. A caller that
 * does not reach it is refused before the route says whether the target exists.
 */
export function reaching(req: FastifyRequest, targetChatId: string, daemon: Reached): string {
  if (!reaches(req, targetChatId, daemon)) {
    throw refuse(
      403,
      'agents_control_chats_off',
      agentsControlChatsOff(
        `${req.method} ${req.routeOptions.url} on chat ${targetChatId}, which this chat did not start and which did not start it,`,
      ),
    );
  }
  return targetChatId;
}

/** This host's chats as a listing shows them to the caller: all of them, or the ones a chat may reach. */
export function listedChats(req: FastifyRequest, daemon: Reached): ChatState[] {
  const all = daemon.listAll();
  const caller = callerOf(req);
  if (caller.kind === 'host') return all;
  const rows = new Map(all.map((c) => [c.chatId, c]));
  const switchOn = daemon.opts.agentsControlChats();
  return all.filter((c) => mayReach(caller.chatId, c.chatId, rows, switchOn));
}
